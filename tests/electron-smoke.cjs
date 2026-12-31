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
async function run() {
  await app.whenReady();
  const ipc = guardedIpc(ipcMain, pathToFileURL(page).href);
  const launch = launchPath(root);
  fs.mkdirSync(path.join(launch, 'Meta'), { recursive: true });
  fs.mkdirSync(path.join(launch, 'Files'));
  fs.writeFileSync(path.join(launch, 'Meta', 'info.json'), JSON.stringify({ bookId: 'launch-book', formatVersion: 1 }));
  fs.writeFileSync(path.join(launch, 'book.json'), JSON.stringify({
    schema: 2, title: 'Launch book', chapters: [{ id: 'chapter', title: 'One', scenes: [{ id: 'scene1', title: 'Scene' }] }]
  }));
  const other = path.join(path.dirname(launch), 'Second book.mwt');
  fs.cpSync(launch, other, { recursive: true });
  fs.writeFileSync(path.join(other, 'Meta', 'info.json'), JSON.stringify({ bookId: 'second-book', formatVersion: 1 }));
  fs.writeFileSync(path.join(other, 'Files', 'scene1.html'), '<p>Second manuscript</p>');
  const benchmark = process.env.ENWRITER_BENCH === '1';
  let failSave = !benchmark;
  const lib = create({
    app: { getPath: (key) => key === 'userData' ? root : path.join(root, key), getVersion: () => '0.9.0' },
    shell: {}, dialog: {}, packageQueue,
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
