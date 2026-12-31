'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { setup } = require('./helpers');

async function fixture(t) {
  const base = await setup();
  const { root, libDir, launch } = base;
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let picked;
  const h = launch({ showOpenDialog: async () => ({ filePaths: [picked] }) });
  const book = await h['book:create']('Draft');
  const dir = path.join(libDir, 'Draft.mwt');
  await h['book:open'](book.id);
  const index = await h['novel:load']();
  const scene = 'scene';
  index.chapters[0].scenes.push({ id: scene, title: 'Opening', words: 2 });
  await h['index:write'](index);
  const write = (html) => h['chapter:write'](scene, html);
  await write('<p>First draft</p>');
  const status = () => h['backup:status']();
  const folder = (await status()).folder;
  const choose = (target) => { picked = target; return h['backup:choose'](); };
  const configure = (options) => h['backup:configure']({ enabled: true, minutes: 15, keep: 10, ...options });
  return { ...base, h, book, dir, folder, scene, write, status, choose, configure };
}

test('EW-011: scheduled backups respect the interval, changes, preference persistence and session end', async (t) => {
  const { h, launch, status, configure, write } = await fixture(t);
  const now = Date.now();
  const minute = 60000;
  await h.lib.tick(now + minute);
  assert.equal((await status()).items.length, 0);
  await h.lib.tick(now + 16 * minute);
  assert.equal((await status()).items[0].reason, 'scheduled');
  await h.lib.tick(now + 40 * minute);
  assert.equal((await status()).items.length, 1);
  await configure({ enabled: false, keep: 4 });
  await write('Changed');
  await h.lib.tick(now + 60 * minute);
  assert.equal((await status()).items.length, 1);
  assert.equal((await launch()['backup:status']()).enabled, false);
  await configure({ minutes: 5 });
  await h['book:close']();
  assert.equal((await status()).items[0].reason, 'session');
  assert.equal((await launch()['backup:status']()).minutes, 5);
  await assert.rejects(configure({ keep: 0 }));
  await assert.rejects(configure({ minutes: -1 }));
});

test('EW-011: refuse overlapping folders, persist a separate destination and tolerate a disconnected drive', async (t) => {
  const { h, root, libDir, choose, status, write, launch } = await fixture(t);
  await assert.rejects(choose(libDir), /outside/);
  const external = path.join(root, 'external');
  await fs.mkdir(external);
  await choose(external);
  const selected = (await status()).folder;
  assert.equal(selected, path.join(await fs.realpath(external), 'enWriter Backups'));
  await h['backup:create']();
  assert.equal((await launch()['backup:status']()).items.length, 1);
  await fs.rename(external, external + '-offline');
  await write('Still saved');
  await h.lib.tick(Date.now() + 3600000);
  assert.match((await status()).error, /unavailable/);
  assert.equal(await h['chapter:read']('scene'), 'Still saved');
  await assert.rejects(fs.access(external), { code: 'ENOENT' });
  await fs.rename(external + '-offline', external);
  await h.lib.tick(Date.now() + 3600000);
  assert.equal((await status()).items.length, 2);
  assert.equal((await status()).error, '');
});

test('EW-012: retain verified copies per book and leave unrelated or modified folders intact', async (t) => {
  const { h, status, configure, write, folder } = await fixture(t);
  await configure({ keep: 2 });
  const a = await h['backup:create']();
  const extra = path.join(folder, a.id, 'my notes');
  await fs.writeFile(extra, 'keep');
  const other = path.join(folder, '.pending-unrelated');
  await fs.mkdir(other);
  const old = await h['backup:create']();
  await write('Revision 2');
  await h['backup:create']();
  await write('Revision 3');
  await h['backup:create']();
  assert.equal((await status()).items.length, 3);
  await assert.rejects(fs.access(path.join(folder, old.id)), { code: 'ENOENT' });
  assert.equal(await fs.readFile(extra, 'utf8'), 'keep');
  assert.ok((await fs.stat(other)).isDirectory());
  const second = await h['book:create']('Second');
  await h['book:open'](second.id);
  await h['backup:create']();
  assert.ok((await status()).items.some((m) => m.title === 'Draft'));
});

test('EW-013: recover a verified full package as a separate book without altering the original', async (t) => {
  const { h, book, scene, write, status, libDir } = await fixture(t);
  await h['snapshot:create']({ force: true });
  const { id } = await h['backup:create']();
  const summary = await h['backup:verify'](id);
  assert.equal(summary.scenes, 1);
  assert.equal(summary.words, 2);
  assert.ok(summary.files > 5);
  await write('<p>Live draft</p>');
  const restored = await h['backup:restore'](id);
  assert.notEqual(restored.id, book.id);
  assert.equal(await h['chapter:read'](scene), '<p>Live draft</p>');
  assert.equal((await h['library:get']()).books.length, 2);
  await h['book:open'](restored.id);
  assert.equal(await h['chapter:read'](scene), '<p>First draft</p>');
  assert.equal((await h['snapshot:list']()).length, 1);
  assert.ok((await fs.readdir(path.join(libDir, 'Draft (recovered).mwt', 'History'))).length);
  assert.ok((await status()).items.some((m) => m.id === id));
});

test('EW-013: an interrupted swap resumes with the new Files folder and staged index', async (t) => {
  const { h, dir, scene, launch, book, write } = await fixture(t);
  const { snapshot } = await h['snapshot:create']({ force: true });
  await write('Changed');
  await h['book:close']();
  const work = path.join(dir, '.restore');
  const source = path.join(dir, 'Snapshots', snapshot.id);
  await fs.mkdir(path.join(work, 'staging'), { recursive: true });
  await fs.mkdir(path.join(work, 'old'));
  await fs.copyFile(path.join(source, 'book.json'), path.join(work, 'staging', 'book.json'));
  await fs.writeFile(path.join(work, 'pending.json'), JSON.stringify({ id: snapshot.id }));
  await fs.rename(path.join(dir, 'Files'), path.join(work, 'old', 'Files'));
  await fs.cp(path.join(source, 'Files'), path.join(dir, 'Files'), { recursive: true });
  const fresh = launch();
  await fresh['book:open'](book.id);
  assert.equal(await fresh['chapter:read'](scene), '<p>First draft</p>');
  await assert.rejects(fs.access(work), { code: 'ENOENT' });
});

test('EW-014: corrupted files cannot be verified or restored, including after a successful preview', async (t) => {
  const { h, folder, libDir, scene } = await fixture(t);
  const { id } = await h['backup:create']();
  await h['backup:verify'](id);
  const file = path.join(folder, id, 'book.mwt', 'Files', scene + '.html');
  await fs.writeFile(file, '<p>Other draft</p>');
  await assert.rejects(h['backup:verify'](id), /verification/);
  await assert.rejects(h['backup:restore'](id), /verification/);
  await assert.rejects(h['backup:restore']('../wrong'));
  assert.equal(await h['chapter:read'](scene), '<p>First draft</p>');
  assert.equal((await fs.readdir(libDir)).filter((n) => n.endsWith('.mwt')).length, 1);
});

test('EW-014: redirected backup content is rejected and does not publish a book', async (t) => {
  const { h, folder, root } = await fixture(t);
  const { id } = await h['backup:create']();
  const target = path.join(root, 'outside');
  await fs.mkdir(target);
  await fs.symlink(target, path.join(folder, id, 'book.mwt', 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(h['backup:restore'](id), { code: 'UNSAFE_PATH' });
  assert.equal((await h['library:get']()).books.length, 1);
});

test('EW-011: private backups stay hidden while locked and restore to the private shelf', async (t) => {
  const { h, book, status } = await fixture(t);
  const earlier = await h['backup:create']();
  await h['private:set']('hunter22');
  await h['private:unlock']('hunter22');
  const { shelves } = await h['library:get']();
  shelves[0].books = [];
  await h['library:write']({ shelves, private: { name: 'Hidden', books: [book.id] } });
  const { id } = await h['backup:create']();
  await h['private:lock']();
  assert.equal((await status()).items.length, 0);
  await assert.rejects(h['backup:restore'](id), /Unlock/);
  await h['private:unlock']('hunter22');
  const copy = await h['backup:restore'](id);
  assert.ok((await h['library:get']()).private.books.includes(copy.id));
  await h['book:delete'](book.id);
  await h['private:lock']();
  assert.equal((await status()).items.length, 0);
  await assert.rejects(h['backup:verify'](earlier.id), /Unlock/);
});

test('EW-013: corrupt staged text leaves the original and pending restore intact', async (t) => {
  const { h, dir, scene, launch, book, write } = await fixture(t);
  const { snapshot } = await h['snapshot:create']({ force: true });
  await write('Live words');
  await h['book:close']();
  const work = path.join(dir, '.restore');
  const stage = path.join(work, 'staging');
  const source = path.join(dir, 'Snapshots', snapshot.id);
  await fs.mkdir(stage, { recursive: true });
  await fs.copyFile(path.join(source, 'book.json'), path.join(stage, 'book.json'));
  await fs.cp(path.join(source, 'Files'), path.join(stage, 'Files'), { recursive: true });
  const staged = path.join(stage, 'Files', scene + '.html');
  await fs.writeFile(staged, 'damaged');
  await fs.writeFile(path.join(work, 'pending.json'), JSON.stringify({ id: snapshot.id }));
  await assert.rejects(launch()['book:open'](book.id), /could not be verified/);
  assert.equal(await fs.readFile(path.join(dir, 'Files', scene + '.html'), 'utf8'), 'Live words');
  assert.equal(await fs.readFile(staged, 'utf8'), 'damaged');
});

test('EW-011: recover the last copy after deletion and a fresh launch', async (t) => {
  const { h, book, launch, scene } = await fixture(t);
  await h['book:delete'](book.id);
  const next = launch();
  const { items } = await next['backup:status']();
  assert.equal(items[0].reason, 'before-delete');
  const copy = await next['backup:restore'](items[0].id);
  await next['book:open'](copy.id);
  assert.equal(await next['chapter:read'](scene), '<p>First draft</p>');
});

test('EW-014: changing the manifest blocks restoration and surfaces a backup warning', async (t) => {
  const { h, status, folder } = await fixture(t);
  const { id } = await h['backup:create']();
  const file = path.join(folder, id, 'manifest.json');
  const m = JSON.parse(await fs.readFile(file));
  await fs.writeFile(file, JSON.stringify({ ...m, title: 'Wrong' }));
  await assert.rejects(h['backup:restore'](id), /verification failed/);
  assert.match((await status()).error, /damaged/);
  assert.ok((await fs.stat(file)).isFile());
});
