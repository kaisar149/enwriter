'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const path = require('node:path');
const plottr = require('../src/plottr');
const lib = require('../src/library');
const { writeAtomic } = require('../src/files');
const { setup } = require('./helpers');

const p = (text) => ({ type: 'paragraph', children: [{ text }] });
const fixture = () => ({
  series: { name: 'Fix', premise: 'A test' }, books: { 1: { title: 'Made Up' }, allIds: [1] },
  beats: { 1: { children: { null: [1], 1: [2] }, index: { 1: { id: 1, title: 'Act', position: 0 }, 2: { id: 2, title: 'auto', position: 0 } } } },
  lines: [{ id: 1, bookId: 1, title: 'Main', color: '#000000' }],
  cards: [{ id: 2, lineId: 1, beatId: 2, title: 'B', positionWithinLine: 1, description: [p('<img onerror=x>')], characters: [7] },
    { id: 1, lineId: 1, beatId: 2, title: 'A', positionWithinLine: 0, description: [p('one')] }],
  attributes: { characters: [{ id: 1, name: 'shortDescription', type: 'base-attribute' }, { id: 2, name: 'Age', type: 'text' }] },
  characters: [{ id: 7, name: 'Ann', notes: [p('<script>')], attributes: [{ id: 1, bookId: 'all', value: 'short' }, { id: 2, bookId: 'all', value: '9' }] }],
  places: [], notes: [], tags: []
});

test('maps beats, cards and attributes, and escapes rich text', () => {
  const r = plottr.convert(fixture(), '1', 'Made Up');
  assert.deepEqual(r.index.chapters.map((c) => c.title), ['Act']);
  assert.deepEqual(r.index.chapters[0].scenes.map((s) => s.title), ['A', 'B']);
  const c = r.index.characters[0];
  assert.equal(c.short, 'short');
  assert.deepEqual(c.attributes, [{ k: 'Age', v: '9' }]);
  assert.equal(r.files[c.id], '<p>&lt;script&gt;</p>');
  assert.equal(r.index.chapters[0].scenes[1].characters[0], c.id);
});

test('refuses damaged, unrelated and oversized files; ignores fake images', () => {
  for (const bad of ['{', '{"a":1}', 'null']) assert.throws(() => plottr.parse(Buffer.from(bad)));
  assert.throws(() => plottr.parse({ length: plottr.MAX_BYTES + 1 }), /50 MB/);
  assert.equal(plottr.imageOf({ images: { 1: { data: 'data:image/png;base64,PHN2Zz4=' } } }, 1), null);
});

test('EW-001: Plottr import preserves unrelated .import- folders', async (t) => {
  const { root, libDir, launch } = await setup();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const folder = path.join(libDir, '.import-research');
  const notes = path.join(folder, 'notes.txt');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(notes, 'keep me');
  const file = path.join(root, 'example.pltr');
  await fs.writeFile(file, JSON.stringify(fixture()));
  const h = launch({ showOpenDialog: async () => ({ filePaths: [file] }) });
  await h['plottr:pick']();
  assert.equal((await h['plottr:import']('1', {})).title, 'Made Up');
  const names = await fs.readdir(libDir);
  assert.ok(names.includes('.import-research'), 'Import deleted an unrelated folder');
  assert.equal(await fs.readFile(notes, 'utf8'), 'keep me');
});

test('EW-001: failed import and retry preserve another import and the source file', async (ctx) => {
  const t = await setup();
  ctx.after(() => fs.rm(t.root, { recursive: true, force: true }));
  const other = '.import-41916713-9fb2-4b14-9bbb-461a25450a23';
  const notes = path.join(t.libDir, other, 'notes.txt');
  await fs.mkdir(path.dirname(notes), { recursive: true });
  await fs.writeFile(notes, 'in progress');
  const file = path.join(t.root, 'f.pltr');
  const source = JSON.stringify(fixture());
  await fs.writeFile(file, source);
  let fail = true;
  const h = {};
  lib.create({
    app: { getPath: (k) => path.join(t.root, k), getVersion: () => '0.8.4' }, shell: {},
    dialog: { showOpenDialog: async () => ({ filePaths: [file] }) },
    writeAtomic: (f, d) => (fail && f.endsWith('book.json') ? Promise.reject(new Error('disk full')) : writeAtomic(f, d))
  }).register({ handle: (n, f) => { h[n] = (...a) => f(null, ...a); }, on() {} });
  await h['plottr:pick']();
  await assert.rejects(h['plottr:import']('1', {}), /disk full/);
  assert.deepEqual((await fs.readdir(t.libDir)).filter((n) => /mwt|import/.test(n)), [other]);
  assert.equal(await fs.readFile(notes, 'utf8'), 'in progress');
  fail = false;
  await h['plottr:import']('1', {});
  assert.deepEqual((await h['library:get']()).books.map((b) => b.title), ['Made Up']);
  assert.deepEqual((await fs.readdir(t.libDir)).filter((n) => n.startsWith('.import-')), [other]);
  assert.equal(await fs.readFile(notes, 'utf8'), 'in progress');
  assert.equal(await fs.readFile(file, 'utf8'), source);
});
