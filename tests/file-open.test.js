'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { packagePaths, listen } = require('../src/file-open');
const { setup } = require('./helpers');
const { validate } = require('../src/ipc');

test('EW-015: package one book type and install a reversible Windows folder action', async () => {
  const { build } = require('../package.json');
  const types = build.fileAssociations.filter((item) => item.ext === 'mwt');
  assert.equal(types.length, 1);
  assert.equal(types[0].isPackage, true);
  assert.equal(types[0].role, 'Editor');
  assert.equal(types[0].mimeType, 'application/x-enwriter-book');
  assert.equal(build.mac.extendInfo?.CFBundleDocumentTypes, undefined);
  const script = await fs.readFile(path.resolve(__dirname, '..', build.nsis.include), 'utf8');
  assert.ok(script.includes('Directory\\shell\\enWriter.Book'));
  assert.ok(script.includes('System.FileName:~>".mwt"'));
  assert.ok(script.includes('"$appExe" "%1"'));
  assert.ok(script.includes('DeleteRegKey SHCTX "${ENWRITER_BOOK_VERB}"'));
});

test('EW-015: parse local paths and file URLs without interpreting options or web URLs', () => {
  const base = path.resolve('somewhere');
  const book = path.join(base, 'Two words #1 雪.MWT');
  assert.deepEqual(packagePaths(['--profile=wrong.mwt', 'https://example.org/a.mwt', 'file://other/remote.mwt',
    'not.mwt.bak', 'random', 'file:///%not-valid.mwt', 'Two words #1 雪.MWT', pathToFileURL(book).href], base), [book]);
});

function application(lock = true) {
  const app = new EventEmitter();
  app.requestSingleInstanceLock = (data) => { app.data = data; return lock; };
  app.quit = () => { app.quitting = true; };
  return app;
}

test('EW-015: queue startup, macOS open-file and second-instance requests until consumed', async () => {
  const app = application();
  let focused = 0;
  const queue = listen(app, ['First.mwt'], () => { focused++; });
  assert.deepEqual(app.data.packages, [path.resolve('First.mwt')]);
  let prevented = false;
  app.emit('open-file', { preventDefault() { prevented = true; } }, path.resolve('Second.mwt'));
  app.emit('second-instance', {}, ['exe', 'Third.mwt'], path.resolve('elsewhere'));
  app.emit('second-instance', {}, ['exe'], process.cwd(), { packages: [path.resolve('Fourth.mwt')] });
  assert.equal(focused, 3);
  assert.ok(prevented);
  for (const file of ['First.mwt', 'Second.mwt', 'elsewhere/Third.mwt', 'Fourth.mwt']) {
    assert.equal(await queue.next((p) => p), path.resolve(file));
  }
  assert.equal(await queue.next((p) => p), null);
  const second = application(false);
  assert.equal(listen(second, ['Fifth.mwt'], () => {}), null);
  assert.ok(second.quitting);
  assert.deepEqual(second.data.packages, [path.resolve('Fifth.mwt')]);
});

async function fixture(t) {
  const { root, launch, libDir } = await setup();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let file;
  const h = launch({ showOpenDialog: async () => ({ canceled: !file, filePaths: [file] }) });
  const a = await h['book:create']('First');
  const b = await h['book:create']('Second');
  const dir = path.join(libDir, 'Second.mwt');
  const choose = (p) => { file = p; return h['book:choose-package'](); };
  return { h, root, libDir, a, b, dir, choose };
}

test('EW-015: select the actual library book and keep the current one on cancellation or invalid input', async (t) => {
  const { h, root, a, b, dir, choose } = await fixture(t);
  await h['book:open'](a.id);
  assert.equal(await choose(null), null);
  const file = path.join(root, 'plain.mwt');
  await fs.writeFile(file, 'text');
  await assert.rejects(choose(file), /folder/);
  await assert.rejects(choose(root), /folder/);
  assert.equal((await h['novel:load']()).title, 'First');
  assert.deepEqual(await choose(dir), { id: b.id, external: false });
  await h['book:open'](b.id);
  assert.equal((await h['novel:load']()).title, 'Second');
  for (const name of ['book:next-package', 'book:choose-package']) assert.throws(() => validate(name, [dir]), /Invalid/);
});

test('EW-015: external copy opens in place and cannot redirect edits to its library namesake', async (t) => {
  const { h, root, dir, b, choose } = await fixture(t);
  const copy = path.join(root, 'External copy.mwt');
  await fs.writeFile(path.join(root, 'manifest.json'), '{}');
  await fs.cp(dir, copy, { recursive: true });
  const selected = await choose(copy);
  assert.equal(selected.external, true);
  assert.notEqual(selected.id, b.id);
  assert.equal(JSON.stringify(selected).includes(root), false);
  await h['book:open'](selected.id);
  await h['chapter:write']('scene', 'outside');
  assert.equal(await fs.readFile(path.join(copy, 'Files', 'scene.html'), 'utf8'), 'outside');
  await h['book:rename'](b.id, 'Renamed');
  assert.equal(await h['chapter:read']('scene'), 'outside');
  await h['book:open'](b.id);
  assert.equal(await h['chapter:read']('scene'), '');
  assert.equal((await h['library:get']()).books.length, 2);
});

test('EW-015: reject redirected packages, locked shelves, backups and ambiguous library ids', async (t) => {
  const { h, dir, libDir, b, choose, root } = await fixture(t);
  const link = path.join(root, 'Link.mwt');
  await fs.symlink(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(choose(link), { code: 'UNSAFE_PATH' });
  await h['book:open'](b.id);
  const backup = await h['backup:create']();
  const { folder } = await h['backup:status']();
  await assert.rejects(choose(path.join(folder, backup.id, 'book.mwt')));
  await h['book:close']();
  await h['private:set']('hunter22');
  await h['private:unlock']('hunter22');
  const { shelves } = await h['library:get']();
  await h['library:write']({ shelves, private: { name: 'Private', books: [b.id] } });
  await h['private:lock']();
  await assert.rejects(choose(dir), /unavailable/);
  await h['private:unlock']('hunter22');
  await fs.cp(dir, path.join(libDir, 'Duplicate.mwt'), { recursive: true });
  await assert.rejects(choose(dir), /duplicated/);
});

test('EW-015: an external package uses recovery and rechecks its identity on open', async (t) => {
  const { h, root, dir, choose } = await fixture(t);
  const copy = path.join(root, 'Damaged.mwt');
  await fs.cp(dir, copy, { recursive: true });
  await fs.writeFile(path.join(copy, 'book.json'), '{broken');
  const selected = await choose(copy);
  const result = await h['book:open'](selected.id);
  assert.equal(result.recovery.id, selected.id);
  assert.equal(result.recovery.reason, 'damaged');
  await h['book:recover'](selected.id, { blank: true });
  assert.equal((await h['book:open'](selected.id)).id, selected.id);
  await h['book:close']();
  await fs.writeFile(path.join(copy, 'Meta', 'info.json'), '{"bookId":"replacement"}');
  await assert.rejects(h['book:open'](selected.id), /changed/);
});
