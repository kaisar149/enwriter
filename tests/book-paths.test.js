'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { setup } = require('./helpers');
const { checked } = require('../src/book-paths');

const linkDir = (target, name) => fs.symlink(target, name, process.platform === 'win32' ? 'junction' : 'dir');
const unsafe = { code: 'UNSAFE_PATH' };
async function fixture(t) {
  const { root, launch, libDir } = await setup();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const outside = path.join(root, 'outside');
  const dest = path.join(root, 'destination');
  await fs.mkdir(outside);
  await fs.mkdir(dest);
  const h = launch({ showOpenDialog: async () => ({ filePaths: [dest] }) });
  const { id } = await h['book:create']('Draft');
  await h['book:open'](id);
  const sid = (await h['novel:load']()).chapters[0].id;
  await h['chapter:write'](sid, 'original');
  const dir = path.join(libDir, 'Draft.mwt');
  return { dir, h, launch, id, sid, outside, dest, files: path.join(dir, 'Files') };
}

test('EW-002: reject a linked Files directory on open and during active edits', async (t) => {
  const { h, files, outside, launch, id, sid, dir } = await fixture(t);
  await assert.rejects(checked(dir, '..', 'elsewhere'), unsafe);
  const sample = path.join(outside, sid + '.html');
  await fs.writeFile(sample, 'untouched');
  await fs.rename(files, files + '.saved');
  await linkDir(outside, files);
  await assert.rejects(launch()['book:open'](id), unsafe);
  await assert.rejects(h['chapter:read'](sid));
  await assert.rejects(h['chapter:write'](sid, 'new'), unsafe);
  await assert.rejects(h['chapter:delete'](sid), unsafe);
  await assert.rejects(h['chapter:create'](), unsafe);
  await assert.rejects(h['snapshot:create']({ force: true }), unsafe);
  assert.deepEqual(await fs.readdir(outside), [sid + '.html']);
  assert.equal(await fs.readFile(sample, 'utf8'), 'untouched');
});

test('EW-002: reject a linked chapter file', async (t) => {
  const { h, files, outside } = await fixture(t);
  const sample = path.join(outside, 'sample');
  const link = path.join(files, 'linked.html');
  await fs.writeFile(sample, 'untouched');
  // Windows file symlinks can require developer mode. Also exercise hard links there.
  if (process.platform === 'win32') await fs.link(sample, link);
  else await fs.symlink(sample, link);
  await assert.rejects(h['chapter:read']('linked'));
  await assert.rejects(h['chapter:write']('linked', 'change'), unsafe);
  await assert.rejects(h['snapshot:create']({ force: true }), unsafe);
  assert.equal(await fs.readFile(sample, 'utf8'), 'untouched');
});

test('EW-002: linked snapshot contents block restoration without altering live text', async (t) => {
  const { h, dir, outside, sid } = await fixture(t);
  const { snapshot } = await h['snapshot:create']({ force: true });
  await h['chapter:write'](sid, 'current');
  const link = path.join(dir, 'Snapshots', snapshot.id, 'Files', 'nested');
  await linkDir(outside, link);
  await assert.rejects(h['snapshot:restore'](snapshot.id), unsafe);
  assert.equal(await h['chapter:read'](sid), 'current');
  await fs.unlink(link);
  await h['snapshot:restore'](snapshot.id);
  assert.equal(await h['chapter:read'](sid), 'original');
});

test('EW-002: snapshot listing and creation refuse a redirected snapshot root', async (t) => {
  const { h, dir, outside } = await fixture(t);
  await linkDir(outside, path.join(dir, 'Snapshots'));
  await assert.rejects(h['snapshot:list'](), unsafe);
  await assert.rejects(h['snapshot:create']({ force: true }), unsafe);
  assert.deepEqual(await fs.readdir(outside), []);
});

test('EW-002: library move refuses nested links and succeeds after removal', async (t) => {
  const { h, dir, dest, outside, sid, files } = await fixture(t);
  await h['book:close']();
  const link = path.join(dir, 'Meta', 'other');
  await linkDir(outside, link);
  await h['library:choose-folder']();
  await assert.rejects(h['library:apply-folder']('move'), /could not be copied/);
  assert.deepEqual(await fs.readdir(dest), []);
  assert.equal(await fs.readFile(path.join(files, sid + '.html'), 'utf8'), 'original');
  await fs.unlink(link);
  await h['library:choose-folder']();
  assert.equal((await h['library:apply-folder']('move')).moved, 1);
  assert.equal(await fs.readFile(path.join(dest, 'Draft.mwt', 'Files', sid + '.html'), 'utf8'), 'original');
});

test('EW-002: a linked package or metadata directory is left out of the library', async (t) => {
  const { h, dir, id, outside } = await fixture(t);
  await h['book:close']();
  const meta = path.join(dir, 'Meta');
  const saved = path.join(outside, 'metadata');
  await fs.rename(meta, saved);
  await linkDir(saved, meta);
  assert.deepEqual((await h['library:get']()).books, []);
  await assert.rejects(h['book:open'](id), /Book not found/);
  await fs.unlink(meta);
  await fs.rename(saved, meta);
  const moved = path.join(outside, 'book');
  await fs.rename(dir, moved);
  await linkDir(moved, dir);
  assert.deepEqual((await h['library:get']()).books, []);
  await assert.rejects(h['book:open'](id), /Book not found/);
  assert.equal(JSON.parse(await fs.readFile(path.join(moved, 'Meta', 'info.json'))).bookId, id);
});

test('EW-002: recovery refuses redirected snapshot files before replacing a damaged index', async (t) => {
  const { h, dir, id, outside } = await fixture(t);
  const { snapshot } = await h['snapshot:create']({ force: true });
  await h['book:close']();
  const index = path.join(dir, 'book.json');
  await fs.writeFile(index, '{broken');
  const files = path.join(dir, 'Snapshots', snapshot.id, 'Files');
  await fs.rename(files, files + '.saved');
  await linkDir(outside, files);
  await assert.rejects(h['book:recover'](id, { snapshot: snapshot.id }), unsafe);
  assert.equal(await fs.readFile(index, 'utf8'), '{broken');
});

test('EW-002: history reads and writes refuse a redirected history directory', async (t) => {
  const { dir, outside, sid } = await fixture(t);
  const history = require('../src/history').open(dir);
  const folder = path.join(dir, 'History');
  await fs.rename(folder, folder + '.saved');
  await linkDir(outside, folder);
  await assert.rejects(history.read(), unsafe);
  await assert.rejects(history.index({ chapters: [{ id: sid }] }), unsafe);
  assert.deepEqual(await fs.readdir(outside), []);
});
