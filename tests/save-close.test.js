'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { guardClose } = require('../src/close-guard');

global.window = {};
require('../src/renderer/outbox');
const { outbox } = window.emw;

test('a failed write stays unsaved until it succeeds', async () => {
  let fail = true;
  const done = [];
  outbox.put('file:a', async () => { if (fail) throw new Error('disk'); done.push('a'); }, 'text');
  assert.equal(await outbox.drain(), false);
  assert.equal(outbox.peek('file:a'), 'text');
  fail = false;
  assert.equal(await outbox.drain(), true);
  assert.deepEqual(done, ['a']);
  assert.equal(outbox.size, 0);
});

test('EW-003: a failed replacement stays queued until the next retry', async () => {
  let attempts = 0;
  outbox.put('k', async () => {
    outbox.put('k', async () => { if (++attempts === 1) throw Error('disk full'); }, 'new');
  }, 'old');
  assert.equal(await outbox.drain(), false);
  assert.equal(outbox.peek('k'), 'new');
  assert.equal(attempts, 1);
  assert.equal(await outbox.drain(), true);
  assert.equal(attempts, 2);
  assert.equal(outbox.size, 0);
});

// The timeout is generous so a busy machine cannot turn a prompt reply into a "slow" one.
function rig(replies, answers, timeout = 2000) {
  const ipcMain = new EventEmitter();
  const win = new EventEmitter();
  const state = { closed: false, asked: 0 };
  win.webContents = { send: () => { const r = replies.shift(); if (r !== undefined) setImmediate(() => ipcMain.emit('close-ready', { sender: win.webContents }, r)); } };
  win.isDestroyed = () => state.closed;
  win.close = () => {
    let stopped = false;
    win.emit('close', { preventDefault: () => { stopped = true; } });
    if (!stopped) { state.closed = true; win.emit('closed'); }
  };
  const dialog = { showMessageBox: async () => { state.asked++; return { response: answers.shift() }; } };
  guardClose({ win, ipcMain, dialog, timeout });
  return { win, state };
}
const wait = () => new Promise((r) => setTimeout(r, 80));

test('close: saved closes without asking', async () => {
  const { win, state } = rig([true], []);
  win.close(); await wait();
  assert.deepEqual(state, { closed: true, asked: 0 });
});
test('close: failure with Keep open stays open', async () => {
  const { win, state } = rig([false], [1]);
  win.close(); await wait();
  assert.deepEqual(state, { closed: false, asked: 1 });
});
test('close: retry after failure, then closes', async () => {
  const { win, state } = rig([false, true], [0]);
  win.close(); await wait();
  assert.deepEqual(state, { closed: true, asked: 1 });
});
test('close: no answer in time asks; only an explicit Quit discards', async () => {
  const { win, state } = rig([], [2], 20);
  win.close(); await wait();
  assert.deepEqual(state, { closed: true, asked: 1 });
});
