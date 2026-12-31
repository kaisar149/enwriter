'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { setup, knownIssue } = require('./helpers');

async function renderer(t) {
  const calls = [];
  const emw = { actions: {}, flushHooks: [], toast() {}, store: {
    load(data) { this.data = data; }
  } };
  const api = {
    async openBook(id) { calls.push(id); },
    async closeBook() { calls.push(null); },
    async loadNovel() { return { title: calls.at(-1) }; }
  };
  const context = vm.createContext({
    window: { emw, api }, setTimeout, clearTimeout,
    document: { dispatchEvent() {} }, CustomEvent: class {}
  });
  for (const name of ['outbox.js', 'book.js']) {
    const filename = path.join(__dirname, '../src/renderer', name);
    vm.runInContext(await fs.readFile(filename, 'utf8'), context, { filename });
  }
  t.after(() => emw.outbox.clear());
  assert.equal(await emw.book.open('first'), true);
  assert.deepEqual(calls, ['first']);
  return { emw, calls, api };
}

test('book switch waits for a pending write and leaves the old book active on failure', async (t) => {
  const { emw, calls } = await renderer(t);
  let fail = true;
  emw.outbox.put('scene', async () => { if (fail) throw Error('disk full'); }, 'draft');
  assert.equal(await emw.book.open('second'), false);
  assert.equal(emw.book.id, 'first');
  assert.deepEqual(calls, ['first']);
  assert.equal(emw.outbox.peek('scene'), 'draft');
  fail = false;
  assert.equal(await emw.book.open('second'), true);
  assert.equal(emw.outbox.size, 0);
  assert.deepEqual(calls, ['first', 'second']);
});

test('failed novel load reopens the original book before further writes', async (t) => {
  const { emw, calls, api } = await renderer(t);
  api.loadNovel = async () => { throw Error('read failed'); };
  assert.equal(await emw.book.open('second'), false);
  assert.deepEqual(calls, ['first', 'second', 'first']);
  assert.equal(emw.book.id, 'first');
  assert.equal(emw.store.data.title, 'first');
});

test('EW-003: a successful drain includes replacement text queued during a write', async (t) => {
  const { emw: { outbox } } = await renderer(t);
  const saved = [];
  outbox.put('scene', async () => {
    saved.push('old');
    outbox.put('scene', async () => saved.push('new'), 'new');
  }, 'old');
  assert.equal(await outbox.drain(), true);
  assert.deepEqual(saved, ['old', 'new']);
  assert.equal(outbox.size, 0);
});

for (const action of ['switch', 'close']) {
  test('EW-004: a failed persistence hook blocks book ' + action, async (t) => {
    const { emw, calls } = await renderer(t);
    let attempted = false;
    const fail = async () => { attempted = true; throw Error('cannot prepare write'); };
    if (action === 'switch') emw.actions.flush = fail;
    else emw.flushHooks.push(fail);
    const target = action === 'switch' ? 'second' : null;
    const leave = () => target ? emw.book.open(target) : emw.book.close();
    assert.equal(await leave(), false);
    assert.equal(attempted, true);
    assert.deepEqual(calls, ['first']);
    assert.equal(emw.book.id, 'first');
    emw.actions.flush = async () => true;
    emw.flushHooks.length = 0;
    assert.equal(await leave(), true);
    assert.equal(emw.book.id, target);
  });
}

test('EW-004: explicit save failures block switching even with an empty queue', async (t) => {
  const { emw, calls } = await renderer(t);
  const order = [];
  emw.flushHooks.push(() => { order.push('note'); return false; });
  emw.actions.flush = () => { order.push('index'); return true; };
  assert.equal(await emw.book.open('second'), false);
  assert.deepEqual(order, ['note', 'index']);
  emw.flushHooks.length = 0;
  emw.actions.flush = () => false;
  assert.equal(await emw.book.close(), false);
  assert.deepEqual(calls, ['first']);
});

test('EW-004: a note edited during the index save prevents switching', async (t) => {
  const { emw, calls } = await renderer(t);
  let dirty = false;
  const note = () => { dirty = false; };
  note.pending = () => dirty;
  emw.flushHooks.push(note);
  emw.actions.flush = async () => { dirty = true; return true; };
  assert.equal(await emw.book.open('second'), false);
  assert.deepEqual(calls, ['first']);
  emw.actions.flush = async () => true;
  assert.equal(await emw.book.open('second'), true);
  assert.equal(dirty, false);
});

test('EW-004: a rejected close keeps the current book and store intact', async (t) => {
  const { emw, api } = await renderer(t);
  api.closeBook = async () => { throw Error('close failed'); };
  assert.equal(await emw.book.close(), false);
  assert.equal(emw.book.id, 'first');
  assert.equal(emw.store.data.title, 'first');
});

test('EW-005: a structurally invalid book is preserved and routed to recovery', async (t) => {
  const { launch, root, libDir } = await setup();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const book = await launch()['book:create']('Draft');
  const file = path.join(libDir, 'Draft.mwt', 'book.json');
  const malformed = JSON.stringify({ chapters: 'invalid' });
  await fs.writeFile(file, malformed);
  const result = await launch()['book:open'](book.id);
  assert.equal(await fs.readFile(file, 'utf8'), malformed);
  if (result && !result.recovery) knownIssue(t, 'EW-005');
  assert.ok(result.recovery, 'Invalid chapter structure should trigger recovery');
});
