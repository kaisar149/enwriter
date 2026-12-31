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
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'enwriter-smoke-'));
  try {
    const child = require('node:child_process').spawnSync(require('electron'), [__filename], {
      env: { ...process.env, ENWRITER_TEST_PROFILE: profile },
      windowsHide: true, stdio: 'inherit', timeout: 45000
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
const page = path.resolve(__dirname, '../src/renderer/index.html');
async function run() {
  await app.whenReady();
  const ipc = guardedIpc(ipcMain, pathToFileURL(page).href);
  const packageQueue = require('../src/file-open').createQueue();
  const launch = path.join(root, 'documents', 'enWriter', 'Launch book.mwt');
  fs.mkdirSync(path.join(launch, 'Meta'), { recursive: true });
  fs.mkdirSync(path.join(launch, 'Files'));
  fs.writeFileSync(path.join(launch, 'Meta', 'info.json'), JSON.stringify({ bookId: 'launch-book', formatVersion: 1 }));
  fs.writeFileSync(path.join(launch, 'book.json'), JSON.stringify({
    schema: 2, title: 'Launch book', chapters: [{ id: 'chapter', title: 'One', scenes: [{ id: 'scene1', title: 'Scene' }] }]
  }));
  packageQueue.push([path.join(root, 'missing.mwt'), launch]);
  const lib = create({
    app: { getPath: (key) => key === 'userData' ? root : path.join(root, key), getVersion: () => '0.9.0' },
    shell: {}, dialog: {}, writeAtomic, packageQueue
  });
  lib.register(ipc);
  ipc.handle('spell:info', () => ({ system: true, language: null }));
  ipc.handle('spell:set-language', () => ({ system: true, language: null }));
  const win = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false,
    preload: path.resolve(__dirname, '../src/preload.js')
  } });
  ipc.trust(win.webContents);
  await win.loadFile(page);
  const expectLaunch = async () => {
    for (let i = 0; i < 240; i++) {
      if (await win.webContents.executeJavaScript("window.emw.book.id === 'launch-book' && window.emw.view() === 'manuscript'")) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw Error('Launch failed: ' + await win.webContents.executeJavaScript('document.body.innerText.slice(-400)'));
  };
  await expectLaunch();
  const result = await win.webContents.executeJavaScript('(' + exercise.toString() + ')()');
  assert.ok(result.settings);
  assert.match(result.stored, /line-height:1.75/);
  assert.match(result.stored, /color:red/);
  assert.match(result.note, /data-name="Portrait"/);
  assert.match(result.pasted, /<b>Words<\/b>/);
  assert.match(result.recovered, /Restored .*Smoke \(recovered\)/);
  assert.doesNotMatch(result.note + result.stored + result.pasted, /onclick|onerror|iframe|file:|position:|<script/i);
  packageQueue.push([launch]);
  win.webContents.send('book:package-pending');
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
