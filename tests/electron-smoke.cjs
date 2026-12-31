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
  const lib = create({
    app: { getPath: (key) => key === 'userData' ? root : path.join(root, key), getVersion: () => '0.9.0' },
    shell: {}, dialog: {}, writeAtomic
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
  const result = await win.webContents.executeJavaScript('(' + exercise.toString() + ')()');
  assert.ok(result.settings);
  assert.match(result.stored, /line-height:1.75/);
  assert.match(result.stored, /color:red/);
  assert.match(result.note, /data-name="Portrait"/);
  assert.match(result.pasted, /<b>Words<\/b>/);
  assert.doesNotMatch(result.note + result.stored + result.pasted, /onclick|onerror|iframe|file:|position:|<script/i);
  await lib.closeHistory();
  console.log('Electron IPC, editor, paste, note picture and save checks passed.');
}
async function exercise() {
  const settings = window.api.settingsSync();
  const book = await window.api.createBook('Smoke');
  await window.api.openBook(book.id);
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
  return { settings: settings?.theme, stored, note: mini.html(), pasted };
}
run().then(() => app.exit(0), (err) => { console.error(err); app.exit(1); });
