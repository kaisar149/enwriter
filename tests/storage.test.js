'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setup } = require('./helpers');
const { writeAtomic } = require('../src/files');

const read = (f) => fs.readFile(f, 'utf8');
const damaged = async (dir, name) => (await fs.readdir(dir)).filter((n) => n.startsWith(name + '.damaged-'));

async function withBook() {
  const t = await setup();
  const h = t.launch();
  const b = await h['book:create']('Secret');
  await h['book:open'](b.id);
  const novel = await h['novel:load']();
  const dir = path.join(t.libDir, 'Secret.mwt');
  await h['chapter:write'](novel.chapters[0].id, '<p>my words</p>');
  return { ...t, h, b, dir, sid: novel.chapters[0].id, bookJson: path.join(dir, 'book.json') };
}
async function hideBook(t) {
  await t.h['private:set']('hunter22');
  await t.h['private:unlock']('hunter22');
  const l = await t.h['library:get']();
  l.shelves[0].books = [];
  await t.h['library:write']({ shelves: l.shelves, private: { name: 'P', books: [t.b.id] } });
}
const titles = async (h) => (await h['library:get']()).books.map((b) => b.title);

test('overlapping writes all succeed, the last one wins, no temp files stay', async () => {
  const t = await setup();
  const f = path.join(t.root, 'x.json');
  await Promise.all(['a', 'b', 'c', 'd'].map((v) => writeAtomic(f, v)));
  assert.equal(await read(f), 'd');
  assert.deepEqual((await fs.readdir(t.root)).filter((n) => n.endsWith('.tmp')), []);
});

test('a failed write leaves the old file and does not block the queue', async () => {
  const t = await setup();
  const f = path.join(t.root, 'x');
  await writeAtomic(f, 'old');
  await assert.rejects(writeAtomic(f, 12345));
  assert.equal(await read(f), 'old');
  await writeAtomic(f, 'new');
  assert.equal(await read(f), 'new');
});

test('damaged book.json is never replaced, and recovers from a snapshot', async () => {
  const t = await withBook();
  const snap = await t.h['snapshot:create']({ force: true });
  await fs.writeFile(t.bookJson, '{"chap');
  await assert.rejects(t.h['novel:load']());
  await assert.rejects(t.h['book:rename'](t.b.id, 'Other'));
  const h = t.launch();
  const r = await h['book:open'](t.b.id);
  assert.equal(r.recovery.reason, 'damaged');
  assert.equal(r.recovery.snapshots.length, 1);
  assert.equal(await read(t.bookJson), '{"chap');
  await h['chapter:write'](t.sid, '<p>x</p>').then(() => assert.fail(), () => {});   // nothing is open
  await h['book:recover'](t.b.id, { snapshot: snap.snapshot.id });
  assert.equal(JSON.parse(await read(t.bookJson)).chapters[0].id, t.sid);
  assert.equal(await read(path.join(t.dir, 'Files', t.sid + '.html')), '<p>my words</p>');
  assert.equal((await damaged(t.dir, 'book.json')).length, 1);
});

test('missing book.json: recovery when there is text, blank when the folder is empty', async () => {
  const t = await withBook();
  await fs.rm(t.bookJson);
  assert.equal((await t.launch()['book:open'](t.b.id)).recovery.reason, 'missing');
  await fs.rm(path.join(t.dir, 'Files', t.sid + '.html'));
  const h = t.launch();
  assert.equal((await h['book:open'](t.b.id)).recovery, undefined);
  assert.equal((await h['novel:load']()).chapters.length, 1);
});

test('an unreadable scene file is an error, not empty text', async () => {
  const t = await withBook();
  const f = path.join(t.dir, 'Files', t.sid + '.html');
  await fs.rm(f); await fs.mkdir(f);
  await assert.rejects(t.h['chapter:read'](t.sid));
});

test('damaged library.json: the last good copy keeps the private shelf hidden', async () => {
  const t = await withBook();
  await hideBook(t);
  const file = path.join(t.libDir, 'library.json');
  await fs.writeFile(file, '{"shelv');
  const h = t.launch();
  assert.deepEqual(await titles(h), []);
  await assert.rejects(h['book:open'](t.b.id));
  assert.equal((await damaged(t.libDir, 'library.json')).length, 1);
});

test('damaged library.json and copy: everything hidden, nothing written until unlocked', async () => {
  const t = await withBook();
  await hideBook(t);
  const file = path.join(t.libDir, 'library.json');
  await fs.writeFile(file, '{"shelv');
  await fs.writeFile(file + '.bak', 'nope');
  const h = t.launch();
  assert.deepEqual(await titles(h), []);
  assert.equal(await read(file), '{"shelv');
  await assert.rejects(h['book:create']('New'));
  await h['private:unlock']('hunter22');
  assert.deepEqual(await titles(h), ['Secret']);
  assert.equal((await damaged(t.libDir, 'library.json')).length, 1);
});

test('damaged settings.json uses its copy and keeps the password', async () => {
  const t = await withBook();
  await hideBook(t);
  await fs.writeFile(t.settings, '{"theme"');
  const h = t.launch();
  assert.equal((await h['private:status']()).enabled, true);
  assert.deepEqual(await titles(h), []);
  await h['settings:set']('theme', 'light');
  assert.match(await read(t.settings), /privateShelf/);
});

test('settings and copy both damaged: hidden books stay hidden until reset', async () => {
  const t = await withBook();
  await hideBook(t);
  await fs.writeFile(t.settings, 'x');
  await fs.writeFile(t.settings + '.bak', 'x');
  let h = t.launch();
  let l = await h['library:get']();
  assert.equal(l.books.length, 0);
  assert.equal(l.privateReset, true);
  await h['settings:set']('theme', 'light');
  h = t.launch();                                   // still hidden after a restart
  assert.deepEqual(await titles(h), []);
  await assert.rejects(h['private:set']('another1'));
  await h['private:reset']();
  assert.deepEqual(await titles(t.launch()), ['Secret']);
});

test('a damaged info.json does not lose the book or its shelf', async () => {
  const t = await withBook();
  await hideBook(t);
  const info = path.join(t.dir, 'Meta', 'info.json');
  await fs.writeFile(info, '');
  assert.deepEqual(await titles(t.launch()), []);   // identified from the copy, still hidden
  await fs.writeFile(info + '.bak', '');
  const h = t.launch();
  assert.equal((await h['library:get']()).warnings.length, 1);
  assert.match(await read(path.join(t.libDir, 'library.json')), new RegExp(t.b.id));
});
