'use strict';
// Run with npm run test:electron. Isolate both the browser profile and library.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { guardedIpc } = require('../src/ipc');
const { create } = require('../src/library');
const { writeAtomic } = require('../src/files');
const launchPath = (profile) => path.join(profile, 'documents', 'enWriter', 'Lançamento 一.mwt');
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'enwriter-smoke-'));
  try {
    const child = require('node:child_process').spawnSync(require('electron'), [
      __filename, path.join(profile, 'missing.mwt'), launchPath(profile)
    ], {
      env: { ...process.env, ENWRITER_TEST_PROFILE: profile, ENWRITER_BENCH: process.argv.includes('--benchmark') ? '1' : '' },
      windowsHide: true, stdio: 'inherit', timeout: 240000
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
    if (!process.exitCode && !process.argv.includes('--benchmark')) {
      const second = path.join(path.dirname(launchPath(profile)), 'Second book.mwt');
      const restart = require('node:child_process').spawnSync(require('electron'), [__filename, second], {
        env: { ...process.env, ENWRITER_TEST_PROFILE: profile, ENWRITER_PRESET_RESTART: '1' },
        windowsHide: true, stdio: 'inherit', timeout: 60000
      });
      if (restart.error) throw restart.error;
      process.exitCode = restart.status ?? 1;
    }
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  return;
}
const root = process.env.ENWRITER_TEST_PROFILE;
assert.ok(root && path.basename(root).startsWith('enwriter-smoke-'));
app.setPath('userData', root);
app.setPath('sessionData', root);
app.disableHardwareAcceleration();
let win;
const packageQueue = require('../src/file-open').listen(app, process.argv.slice(2), () => {
  win.webContents.send('book:package-pending');
});
if (!packageQueue) return; // The second process handed its request to the first.
async function openAgain(file) {
  const child = require('node:child_process').spawn(process.execPath, [__filename, file], {
    windowsHide: true, stdio: 'inherit', timeout: 10000
  });
  const [code] = await require('node:events').once(child, 'exit');
  assert.equal(code, 0);
}
const page = path.resolve(__dirname, '../src/renderer/index.html');
function seedBooks(launch, other) {
  fs.mkdirSync(path.join(launch, 'Meta'), { recursive: true });
  fs.mkdirSync(path.join(launch, 'Files'));
  fs.writeFileSync(path.join(launch, 'Meta', 'info.json'), JSON.stringify({ bookId: 'launch-book', formatVersion: 1 }));
  fs.writeFileSync(path.join(launch, 'book.json'), JSON.stringify({
    schema: 2, title: 'Launch book', chapters: [{ id: 'chapter', title: 'One', scenes: [{ id: 'scene1', title: 'Scene' }] }]
  }));
  fs.cpSync(launch, other, { recursive: true });
  fs.writeFileSync(path.join(other, 'Meta', 'info.json'), JSON.stringify({ bookId: 'second-book', formatVersion: 1 }));
  fs.writeFileSync(path.join(other, 'Files', 'scene1.html'), '<p>Second manuscript</p>');
}
async function run() {
  await app.whenReady();
  const ipc = guardedIpc(ipcMain, pathToFileURL(page).href);
  const launch = launchPath(root);
  const other = path.join(path.dirname(launch), 'Second book.mwt');
  const restart = process.env.ENWRITER_PRESET_RESTART === '1';
  if (!restart) seedBooks(launch, other);
  const benchmark = process.env.ENWRITER_BENCH === '1';
  let failSave = !benchmark && !restart;
  const lib = create({
    app: { getPath: (key) => key === 'userData' ? root : path.join(root, key), getVersion: () => '0.9.0' },
    shell: { showItemInFolder() {} },
    dialog: { showSaveDialog: async opts => ({ filePath: path.join(root, 'proof.' + opts.filters[0].extensions[0]) }) }, packageQueue,
    async writeAtomic(file, ...args) {
      if (failSave && path.basename(file) === 'scene1.html') throw Error('Simulated scene write failure');
      return writeAtomic(file, ...args);
    }
  });
  lib.register(ipc);
  ipc.handle('spell:info', () => ({ system: true, language: null }));
  ipc.handle('spell:set-language', () => ({ system: true, language: null }));
  win = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: !benchmark,
    offscreen: benchmark,
    preload: path.resolve(__dirname, '../src/preload.js')
  } });
  ipc.trust(win.webContents);
  await win.loadFile(page);
  const expectLaunch = async (id = 'launch-book') => {
    for (let i = 0; i < 240; i++) {
      if (await win.webContents.executeJavaScript(`window.emw.book.id === '${id}' && window.emw.view() === 'manuscript' && !document.querySelector('#page').inert`)) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw Error('Launch failed: ' + await win.webContents.executeJavaScript('document.body.innerText.slice(-400)'));
  };
  if (restart) {
    await expectLaunch('second-book');
    await win.webContents.executeJavaScript('(' + checkPresets.toString() + ')(true)');
    await lib.closeHistory();
    console.log('Preset reuse on a second book after Electron restart passed.');
    return;
  }
  await expectLaunch();
  if (benchmark) {
    await require('../scripts/render-history.cjs')(win, launch, lib);
    return;
  }
  await win.webContents.executeJavaScript(`
    window.emw.editor.load('<p>Unsaved first manuscript</p>');
    document.querySelector('#editor').dispatchEvent(new Event('input', { bubbles: true }));
  `);
  const editorHtml = () => win.webContents.executeJavaScript('window.emw.editor.html()');
  await openAgain(other);
  for (let i = 0; i < 240; i++) {
    if (await win.webContents.executeJavaScript("document.body.textContent.includes('the book was left open')")) break;
    if (i === 239) throw Error('Missing failed-switch warning');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(await win.webContents.executeJavaScript('window.emw.book.id'), 'launch-book');
  assert.match(await editorHtml(), /Unsaved first manuscript/);
  failSave = false;
  await openAgain(pathToFileURL(other).href);
  await expectLaunch('second-book');
  assert.match(await editorHtml(), /Second manuscript/);
  assert.match(fs.readFileSync(path.join(launch, 'Files', 'scene1.html'), 'utf8'), /Unsaved first manuscript/);
  await openAgain(launch);
  await expectLaunch();
  assert.match(await editorHtml(), /Unsaved first manuscript/);
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  await win.webContents.executeJavaScript('(' + checkCompilation.toString() + ')()');
  // Drive native keyboard activation even when the smoke window is hidden.
  const keyboard = win.webContents.debugger;
  keyboard.attach();
  try {
    for (const [key, windowsVirtualKeyCode] of [['Tab', 9], ['Enter', 13]]) {
      for (const type of ['keyDown', 'keyUp']) {
        const text = type === 'keyDown' && key === 'Enter' ? '\r' : '';
        await keyboard.sendCommand('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, text });
      }
      if (key === 'Tab') assert.equal(await win.webContents.executeJavaScript('document.activeElement.id'), 'compile-docx');
    }
  } finally { keyboard.detach(); }
  await win.webContents.executeJavaScript('(' + finishCompilation.toString() + ')()');
  assert.match(fs.readFileSync(path.join(root, 'proof.html'), 'utf8'), /Fresh manuscript text/);
  const zip = await require('jszip').loadAsync(fs.readFileSync(path.join(root, 'proof.docx')));
  const documentXml = await zip.file('word/document.xml').async('string');
  assert.match(documentXml, /Final scene\.[\s\S]+Fresh manuscript text/);
  assert.doesNotMatch(documentXml, /Omitted|Middle/);
  await win.webContents.executeJavaScript('(' + checkPresets.toString() + ')(false)');
  const result = await win.webContents.executeJavaScript('(' + exercise.toString() + ')()');
  assert.ok(result.settings);
  assert.match(result.stored, /line-height:1.75/);
  assert.match(result.stored, /color:red/);
  assert.match(result.note, /data-name="Portrait"/);
  assert.match(result.pasted, /<b>Words<\/b>/);
  assert.match(result.recovered, /Restored .*Smoke \(recovered\)/);
  assert.doesNotMatch(result.note + result.stored + result.pasted, /onclick|onerror|iframe|file:|position:|<script/i);
  await openAgain(launch);
  await win.webContents.executeJavaScript("document.getElementById('settings-dialog').close()");
  await expectLaunch();
  await lib.closeHistory();
  console.log('Electron package launch and switching, IPC, editor, paste, note picture, save and backup recovery checks passed.');
}
async function checkCompilation() {
  const get = name => document.getElementById('compile-' + name);
  const open = () => document.querySelector('[data-action="compile"]').click();
  const wait = async predicate => {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw Error('Compilation stalled: ' + get('status').textContent);
  };
  const store = window.emw.store;
  const plot = store.data.plotlines[0].id;
  store.addScene('chapter', plot, { title: 'Omitted' });
  const second = store.addChapter(1, 'Two');
  store.addScene(second, plot, { title: 'Middle' });
  const third = store.addChapter(2, 'Three');
  const ending = store.addScene(third, plot, { title: 'Ending' });
  await window.api.writeChapter(ending, '<p>Final scene.</p>', []);
  window.emw.editor.load('<p>Fresh manuscript text</p>');
  document.querySelector('#editor').dispatchEvent(new Event('input', { bubbles: true }));
  open();
  if (document.activeElement !== get('reset')) throw Error('Missing initial focus');
  get('none').click();
  if (!get('review').disabled || !get('save').disabled) throw Error('Empty selection allowed');
  get('tree').querySelector('.scene input').click();
  get('tree').querySelector('[data-id="' + ending + '"] input').click();
  for (let i = 0; i < 2; i++) get('tree').querySelector('[aria-label="Move Three up"]').click();
  get('review').click();
  await wait(() => !get('save').disabled);
  if (get('preview').textContent !== 'Chapter 1 — Three\n\nFinal scene.\n\nChapter 2 — One\n\nFresh manuscript text' ||
      !get('status').textContent.includes('5 manuscript words'))
    throw Error('Stale preview: ' + get('preview').textContent);
  get('save').click();
  await wait(() => get('status').textContent === 'Proof saved.');
  const docx = get('docx');
  if (docx.disabled || docx.innerText !== 'Save DOCX…') throw Error('DOCX state or name');
  get('save').focus();
  window.finishExportTest = { get, wait, store, ending, third, open };
}
async function finishCompilation() {
  const { get, wait, store, ending, third, open } = window.finishExportTest;
  delete window.finishExportTest;
  const docx = get('docx');
  await wait(() => get('status').textContent === 'DOCX saved.');
  if (document.activeElement !== get('review')) throw Error('Missing focus after export');
  get('title').click();
  if (!docx.disabled) throw Error('Stale DOCX selection');
  get('title').click();
  get('close').click();
  await new Promise(resolve => setTimeout(resolve, 60));
  if (store.data.chapters[0].id !== 'chapter' || !store.deleteScene(ending)) throw Error('Changed editor order or failed deletion');
  open();
  if (get('tree').firstChild.dataset.id !== third) throw Error('Export order not remembered');
  if (!get('missing').innerText.includes('no longer available')) throw Error('Missing selection warning');
  get('reset').click();
  get('close').click();
}

async function checkPresets(restarted) {
  const byId = id => document.getElementById(id);
  const set = (id, value) => {
    const el = byId(id);
    el.value = value;
    el.dispatchEvent(new Event('change'));
  };
  const wait = async test => {
    for (let i = 0; i < 100; i++) {
      if (test()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw Error('Preset check timed out: ' + byId('preset-info').innerText + ' / ' + byId('preset-sample').innerText);
  };
  await wait(() => !byId('compile-tree').childElementCount);
  const { emw } = window;
  if (!restarted) {
    emw.editor.load('<p><span style="font-family:Arial"><i>Italic</i> <b>bold</b></span></p>');
    byId('editor').dispatchEvent(new Event('input', { bubbles: true }));
  }
  const original = emw.editor.html();
  emw.actions.compile();
  const picker = byId('compile-preset');
  const sample = byId('preset-sample');
  const front = byId('compile-front');
  if (restarted) {
    const custom = [...picker.options].find(o => o.text === 'Double spaced');
    if (!custom) throw Error('Missing saved preset after restart');
    set('compile-preset', custom.value);
    await wait(() => sample.textContent.includes('Second manuscript'));
    if (front.value || !document.querySelector('.compile-row.scene input').checked ||
        byId('preset-spacing').value !== '2' || byId('preset-paper').value !== 'A4' ||
        byId('preset-font').value !== 'Georgia') throw Error('Wrong custom layout or leaked book settings');
  } else {
    front.value = 'Writer • writer@example.org';
    front.dispatchEvent(new Event('input'));
    document.querySelector('.compile-row.scene input').click();
    set('compile-preset', 'reading');
    set('preset-paper', 'A4');
    set('preset-spacing', '2');
    set('compile-preset', 'ebook');
    if (!byId('compile-docx').hidden) throw Error('DOCX offered for ebook');
    if (byId('preset-paper') || byId('preset-pages') || !byId('preset-gap')) throw Error('Invalid ebook controls');
    set('compile-preset', 'reading');
    if (byId('preset-paper').value !== 'A4' || byId('preset-spacing').value !== '2') throw Error('Lost print draft');
    byId('preset-reset').click();
    if (byId('preset-spacing').value !== '1.5' || byId('preset-paper').value !== 'Letter') throw Error('Reset failed');
    set('preset-paper', 'A4');
    for (const [action, name] of [['copy', 'My reading copy'], ['rename', 'Double spaced']]) {
      byId('preset-' + action).click();
      byId('dialog-input').value = name;
      byId('dialog-ok').click();
      await wait(() => picker.selectedOptions[0].text === name);
    }
    set('preset-spacing', '2');
    byId('preset-save').click();
    if (localStorage.getItem('emwriter.layoutPresets.v1').includes('writer@example.org')) throw Error('Shared private data');
    document.querySelector('.compile-row.scene input').click();
    await wait(() => sample.querySelector('[style*="italic"]') && sample.querySelector('[style*="bold"]'));
    if (sample.innerHTML.includes('Arial') || !sample.querySelector('.sample-break')) throw Error('Incorrect layout sample');
    byId('compile-none').click();
  }
  if (emw.editor.html() !== original) throw Error('Preset changed editor formatting');
  byId('compile-close').click();
}

async function exercise() {
  const settings = window.api.settingsSync();
  const book = await window.api.createBook('Smoke');
  if (!(await window.emw.book.open(book.id))) throw Error('Could not open the smoke test book');
  const index = await window.api.loadNovel();
  window.emw.store.load(index);
  await window.api.writeIndex(window.emw.store.data);
  if ((await window.api.loadNovel()).schema !== 2) throw Error('Expected a scene-based book');
  const html = '<p onclick="ignored" style="line-height:1.75;position:fixed"><span style="color:red"><b>Words</b></span></p><iframe></iframe>';
  window.emw.editor.load(html);
  await window.api.writeChapter('scene', window.emw.editor.html(), []);
  const stored = await window.api.readChapter('scene');
  const mini = window.emw.mini(document.createElement('div'), { onInput() {} });
  const png = document.createElement('canvas').toDataURL();
  mini.load('<img data-name="Portrait" onerror="ignored" src="' + png + '"><a href="file:///other">label</a>');
  const pasted = window.emw.sanitize(html);
  window.emw.settings.open('backups');
  async function click(label) {
    for (let i = 0; i < 200; i++) {
      const buttons = document.querySelectorAll('.backup-settings:not([inert]) button');
      const button = [...buttons].find((b) => b.textContent === label && !b.disabled);
      if (button) { button.click(); return; }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw Error('Control unavailable: ' + label + ' ' + document.querySelector('.backup-settings')?.textContent);
  }
  await click('Back up open book');
  await click('Verify and preview');
  await click('Restore as a new book');
  const panel = document.querySelector('.backup-settings');
  for (let i = 0; i < 200 && panel.inert; i++) await new Promise((resolve) => setTimeout(resolve, 25));
  return { settings: settings?.theme, stored, note: mini.html(), pasted, recovered: panel.textContent };
}
run().then(() => app.exit(0), (err) => { console.error(err); app.exit(1); });
