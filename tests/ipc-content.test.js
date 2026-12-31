'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { guardedIpc, validate } = require('../src/ipc');
const { bodyFor } = require('../src/content');
const { setup } = require('./helpers');

function harness() {
  const raw = new EventEmitter();
  const handlers = new Map();
  raw.handle = (name, fn) => handlers.set(name, fn);
  const url = 'file:///enWriter/renderer/index.html';
  const frame = { url };
  const sender = { mainFrame: frame, isDestroyed: () => false };
  const ipc = guardedIpc(raw, url);
  ipc.trust(sender);
  return { ipc, raw, frame, sender, event: { sender, senderFrame: frame }, handlers };
}

test('EW-006: only the registered main frame at the application URL reaches handlers', () => {
  const { ipc, frame, sender, event, handlers } = harness();
  let hits = 0;
  ipc.handle('book:open', (e, id) => { hits++; return id; });
  const open = handlers.get('book:open');
  assert.equal(open(event, 'book1'), 'book1');
  for (const e of [{ ...event, sender: { ...sender } }, { sender }, { sender, senderFrame: { ...frame } }]) {
    assert.throws(() => open(e, 'book1'), /Untrusted/);
  }
  frame.url += '.other';
  assert.throws(() => open(event, 'book1'), /Untrusted/);
  frame.url = frame.url.slice(0, -6);
  sender.isDestroyed = () => true;
  assert.throws(() => open(event, 'book1'), /Untrusted/);
  assert.equal(hits, 1);
});

test('EW-006: synchronous settings and close replies use the same guard', () => {
  const { ipc, raw, event } = harness();
  ipc.on('settings:get-sync', (e) => { e.returnValue = 'settings'; });
  const other = { ...event, senderFrame: null };
  raw.emit('settings:get-sync', other);
  assert.equal(other.returnValue, null);
  raw.emit('settings:get-sync', event);
  assert.equal(event.returnValue, 'settings');
  let hits = 0;
  const reply = () => hits++;
  ipc.on('close-ready', reply);
  raw.emit('close-ready', other, true);
  raw.emit('close-ready', event, 'true');
  raw.emit('close-ready', event, true);
  ipc.removeListener('close-ready', reply);
  assert.equal(hits, 1);
  assert.equal(raw.listenerCount('close-ready'), 0);
});

test('EW-008: enforce request size, complexity and channel limits before dispatch', () => {
  const { ipc, handlers, event } = harness();
  ipc.handle('settings:set', () => assert.fail('handler should not run'));
  const set = handlers.get('settings:set');
  const cycle = {};
  cycle.self = cycle;
  for (const input of ['文'.repeat(1500000), cycle, new Array(250001), new Uint8Array(3), Infinity]) {
    assert.throws(() => set(event, 'theme', input), /oversized/);
  }
  assert.throws(() => ipc.handle('unknown', () => {}), /Invalid/);
  assert.doesNotThrow(() => validate('chapter:write', ['scene', 'a'.repeat(5000000), [], undefined]));
});

test('EW-010: reject malformed channel arguments and direct library path changes', () => {
  for (const [name, args] of [
    ['chapter:read', ['../scene']], ['chapter:write', ['scene', {}, []]],
    ['chapter:write', ['scene', '', [null]]], ['library:get', ['extra']],
    ['book:recover', ['id', { snapshot: 's', blank: true }]],
    ['settings:set', ['libraryPath', null]], ['index:write', [{ chapters: 'bad' }]],
    ['snapshot:create', [{ force: 'yes' }]], ['history:export', [{ chapterIds: [null] }]],
    ['library:write', [JSON.parse('{"shelves":[],"__proto__":{}}')]]
  ]) assert.throws(() => validate(name, args), /Invalid/, name);
});

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
test('EW-007: preserve formatting, links, names, pictures and raw thumbnails', () => {
  const html = '<p style="line-height:1.75;text-align:center"><b>Two</b>&nbsp;<i>words</i><br>' +
    '<span style="color:#123456;background-color:rgb(1, 2, 3)">mark</span>' +
    '<a href="https://example.org/">site</a><a href="mailto:a@example.org">email</a>' +
    '<img data-name="Portrait" src="' + png + '"></p>';
  const safe = bodyFor('note', html);
  for (const expected of ['line-height:1.75', 'text-align:center', '<b>Two</b>', '<i>words</i>',
    'color:#123456', 'background-color:rgb', 'https://example.org/', 'mailto:', 'Portrait', png]) assert.ok(safe.includes(expected), expected);
  assert.equal(bodyFor('note', safe), safe);
  assert.equal(bodyFor('thumb-fam-1', png), png);
  assert.throws(() => bodyFor('thumb-1', 'data:image/png;base64,AAAAAAAAAAAAAAAA'), /thumbnail/);
});

test('EW-007: discard active markup, external pictures and unsafe styles while retaining prose', () => {
  const safe = bodyFor('scene', '<p onclick="ignored" style="position:fixed;color:red;background-image:url(bad)">Story' +
    '<script>ignored</script><iframe>ignored</iframe><svg><title>ignored</title></svg>' +
    '<img src="https://example.org/remote"><img src="data:image/png;base64,AAAAAAAAAAAAAAAA">' +
    '<a href="file:///other">label</a><a href="javascript:ignored">text</a><b>unfinished');
  assert.doesNotMatch(safe, /onclick|ignored|script|iframe|svg|img|href|fixed|url/);
  assert.match(safe, /color:red/);
  assert.match(safe, /Story.*label.*text.*unfinished/);
});

test('EW-007: clean persisted HTML on read without rewriting it, and clean before saving', async (t) => {
  const { root, launch, libDir } = await setup();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = launch();
  const book = await h['book:create']('Sample');
  await h['book:open'](book.id);
  const file = path.join(libDir, 'Sample.mwt', 'Files', 'scene.html');
  const raw = '<p onclick="ignored">Draft</p>';
  await fs.writeFile(file, raw);
  assert.equal(await h['chapter:read']('scene'), '<p>Draft</p>');
  assert.equal(await fs.readFile(file, 'utf8'), raw);
  await h['chapter:write']('scene', raw);
  assert.equal(await fs.readFile(file, 'utf8'), '<p>Draft</p>');
});
