'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setup } = require('./helpers');
const { writeAtomic } = require('../src/files');
const { validateBook, SCHEMA } = require('../src/book-schema');

async function fixture(t) {
  const { root, libDir, launch } = await setup();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = launch();
  const { id } = await h['book:create']('Draft');
  const dir = path.join(libDir, 'Draft.mwt');
  const file = path.join(dir, 'book.json');
  const body = (key) => path.join(dir, 'Files', key + '.html');
  const read = () => fs.readFile(file, 'utf8');
  const write = (data) => fs.writeFile(file, JSON.stringify(data));
  const current = JSON.parse(await read());
  return { launch, dir, file, h, id, body, read, write, current };
}

const invalid = { code: 'INVALID_BOOK' };
const newer = { code: 'NEWER_FORMAT' };
const legacy = { title: 'Old draft', chapters: [{ id: 'one', title: 'Opening', words: 2 }, { id: 'two', words: 0 }], extra: { keep: true } };

test('EW-005: reject malformed structures, duplicate file identities and invalid version fields', () => {
  const base = { schema: SCHEMA, chapters: [{ id: 'one', scenes: [{ id: 'first' }] }] };
  for (const patch of [
    { chapters: [] }, { chapters: [null] }, { chapters: [{ id: 'one' }] },
    { chapters: [{ id: '../one', scenes: [] }] }, { chapters: [{ id: 'one', scenes: [null] }] },
    { chapters: [{ id: 'one', scenes: [{ id: 'ONE' }] }] },
    { chapters: [{ id: 'one', scenes: [{ id: 's', characters: [{}] }] }] },
    { characters: [{ id: 'first', name: 'A' }] }, { notes: 'notes' }, { places: [null] },
    { plotlines: [{ id: 'p', name: 1 }] }, { tags: [{ id: '', name: 'T' }] },
    { categories: { notes: {} } }, { characters: [{ id: 'a', name: 'A', attributes: [null] }] },
    { families: [{ id: 'f', name: 'F', links: [null] }] }, { darlings: [null] },
    { schema: 0 }, { schema: '2' }, { schema: null }, { formatVersion: '1' }
  ]) assert.throws(() => validateBook({ ...base, ...patch }), invalid, JSON.stringify(patch));
});

for (const version of [undefined, 1]) {
  test('EW-005: upgrade ' + (version || 'unversioned') + ' once, preserving prose, extensions and the original index', async (t) => {
    const { h, id, read, write, dir, body, launch } = await fixture(t);
    await write({ ...legacy, schema: version });
    const original = await read();
    const html = '<p>Two <b>words</b></p>';
    await fs.writeFile(body('one'), html);
    await h['book:open'](id);
    const [a, b] = await Promise.all([h['novel:load'](), h['novel:load']()]);
    assert.deepEqual(a, b);
    assert.equal(a.schema, SCHEMA);
    assert.deepEqual(a.extra, legacy.extra);
    assert.equal(a.chapters[0].scenes.length, 1);
    assert.deepEqual(a.chapters[1].scenes, []);
    const scene = a.chapters[0].scenes[0];
    assert.equal(scene.words, 2);
    assert.equal(scene.plotline, a.plotlines[0].id);
    assert.equal(await fs.readFile(body(scene.id), 'utf8'), html);
    assert.equal(await fs.readFile(body('one'), 'utf8'), html);
    await h['book:close']();
    const again = launch();
    await again['book:open'](id);
    assert.deepEqual(await again['novel:load'](), a);
    const backups = (await fs.readdir(dir)).filter((n) => n.startsWith('book.json.pre-schema-'));
    assert.equal(backups.length, 1);
    assert.equal(await fs.readFile(path.join(dir, backups[0]), 'utf8'), original);
  });
}

test('EW-005: failure committing an upgrade leaves a readable original and retry makes one scene', async (t) => {
  const { launch, id, file, body, read, write } = await fixture(t);
  await write(legacy);
  await fs.writeFile(body('one'), 'Original words');
  const original = await read();
  let fail = true;
  const h = launch({}, async (target, data) => {
    if (target === file && fail) throw Error('disk full');
    return writeAtomic(target, data);
  });
  await h['book:open'](id);
  await assert.rejects(h['novel:load'](), /disk full/);
  assert.equal(await read(), original);
  assert.equal(await fs.readFile(body('one'), 'utf8'), 'Original words');
  fail = false;
  assert.equal((await h['novel:load']()).chapters[0].scenes.length, 1);
});

test('EW-005: missing legacy text with a nonzero count does not become an empty scene', async (t) => {
  const { h, id, read, write } = await fixture(t);
  await write(legacy);
  await h['book:open'](id);
  await assert.rejects(h['novel:load'](), invalid);
  assert.deepEqual(JSON.parse(await read()), legacy);
});

test('EW-005: reject bad saves, rename and autosave over a damaged index', async (t) => {
  const { h, id, current, read, write } = await fixture(t);
  assert.equal(current.schema, SCHEMA);
  await h['book:open'](id);
  const original = await read();
  await assert.rejects(h['index:write']({ ...current, chapters: [null] }), invalid);
  assert.equal(await read(), original);
  const broken = { ...current, notes: [null] };
  await write(broken);
  await assert.rejects(h['novel:load'](), invalid);
  await assert.rejects(h['index:write'](current), invalid);
  await assert.rejects(h['book:rename'](id, 'Other'));
  await assert.rejects(h['snapshot:create']({ force: true }), invalid);
  assert.deepEqual(JSON.parse(await read()), broken);
});

test('EW-005: future schemas and package versions cannot be opened or reset', async (t) => {
  const { h, id, current, read, write } = await fixture(t);
  for (const version of [{ schema: SCHEMA + 1 }, { formatVersion: 99 }]) {
    const future = { ...current, ...version };
    await write(future);
    assert.equal((await h['library:get']()).books[0].newerFormat, true);
    await assert.rejects(h['book:open'](id), newer);
    await assert.rejects(h['book:recover'](id, { blank: true }), newer);
    await assert.rejects(h['book:rename'](id, 'Other'));
    assert.deepEqual(JSON.parse(await read()), future);
  }
});

test('EW-005: only valid snapshots are offered, and explicit recovery keeps the malformed original', async (t) => {
  const { h, id, dir, current, read, write, launch } = await fixture(t);
  await h['book:open'](id);
  const good = (await h['snapshot:create']({ force: true })).snapshot.id;
  const bad = (await h['snapshot:create']({ force: true })).snapshot.id;
  await fs.writeFile(path.join(dir, 'Snapshots', bad, 'book.json'), '{"chapters":[null]}');
  await assert.rejects(h['snapshot:restore'](bad), invalid);
  assert.deepEqual(JSON.parse(await read()), current);
  await h['book:close']();
  await write({ chapters: 'broken' });
  const original = await read();
  const next = launch();
  const { recovery } = await next['book:open'](id);
  assert.deepEqual(recovery.snapshots.map((s) => s.id), [good]);
  await assert.rejects(next['book:recover'](id, { snapshot: bad }), invalid);
  assert.equal(await read(), original);
  await next['book:recover'](id, { snapshot: good });
  assert.deepEqual(JSON.parse(await read()), current);
  const saved = (await fs.readdir(dir)).find((n) => n.startsWith('book.json.damaged-'));
  assert.equal(await fs.readFile(path.join(dir, saved), 'utf8'), original);
});

test('EW-005: a future package version in the fallback identity blocks opening and recovery', async (t) => {
  const { h, id, dir, read } = await fixture(t);
  const info = path.join(dir, 'Meta', 'info.json');
  const saved = JSON.parse(await fs.readFile(info, 'utf8'));
  await fs.writeFile(info + '.bak', JSON.stringify({ ...saved, formatVersion: 99 }));
  await fs.writeFile(info, '{broken');
  const before = await read();
  await assert.rejects(h['book:open'](id), newer);
  await assert.rejects(h['book:recover'](id, { blank: true }), newer);
  assert.equal(await read(), before);
});

test('EW-005: interrupted restore checks its staged index before swapping any files', async (t) => {
  const { h, id, dir, body, read } = await fixture(t);
  const restore = path.join(dir, '.restore');
  const staging = path.join(restore, 'staging');
  const before = await read();
  await fs.writeFile(body('live'), 'keep this');
  await fs.mkdir(path.join(staging, 'Files'), { recursive: true });
  await fs.writeFile(path.join(staging, 'book.json'), '{"chapters":[null]}');
  await fs.writeFile(path.join(restore, 'pending.json'), '{}');
  await assert.rejects(h['book:open'](id), invalid);
  assert.equal(await read(), before);
  assert.equal(await fs.readFile(body('live'), 'utf8'), 'keep this');
  assert.equal(await fs.readFile(path.join(staging, 'book.json'), 'utf8'), '{"chapters":[null]}');
});
