'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { manuscript, markers } = require('./manuscript-fixture');
const { compile, selection, proof } = require('../src/renderer/compile-model');
const { registerExport, saveExport, proof: adapter } = require('../src/export');

test('compile an edited excerpt, exclude private data and leave editor order intact', async t => {
  const { h, launch, id } = await manuscript(t);
  const book = await h['novel:load']();
  const saved = { order: ['home', 'port', 'sea'], included: ['arrival', 'return'] };
  const { chapters } = selection(book, saved);
  await h['chapter:write']('return', '<p>They came home <i>together</i>.</p>');
  const settings = { number: true, titles: true, separator: '#', title: 'Lantern', front: 'For you', back: 'End' };
  const result = await compile(chapters, settings, h['chapter:read'], new AbortController().signal);
  assert.equal(result.words, 8);
  assert.deepEqual(result.chapters.map(ch => ch.scenes.map(s => s.words)), [[4], [4]]);
  assert.equal(proof(result), 'Lantern\n\nFor you\n\nChapter 1 — Home\n\nThey came home together.\n\nChapter 2 — Port\n\nZoë found the map.\n\nEnd');
  assert.match(result.chapters[0].scenes[0].html, /<i>together/);
  assert.match(result.warnings.join(' '), /Port \/ Arrival contains images/);
  for (const marker of Object.values(markers)) assert.ok(!JSON.stringify(result).includes(marker));
  await h['book:close']();
  const next = launch();
  await next['book:open'](id);
  const again = await next['novel:load']();
  assert.deepEqual(again.chapters, book.chapters);
  again.chapters[0].scenes.shift();
  assert.deepEqual(selection(again, saved).missing, ['arrival']);
  await next['book:close']();
});

test('empty, blank-only, cancelled and reordered scenes', async () => {
  const chapters = [{ id: 'a', scenes: [{ id: 'x' }, { id: 'y' }] }];
  const controller = new AbortController();
  const build = (included, read) => compile(selection({ chapters }, { included, order: ['y', 'x'] }).chapters,
    { separator: '#' }, read, controller.signal);
  await assert.rejects(build([]), /Select/);
  await assert.rejects(build(['x'], () => '<p><br></p>'), /no text/);
  assert.equal(proof(await build(['x','y'], id => id)), 'y\n\n#\n\nx');
  await assert.rejects(build(['x'], () => { controller.abort(); }), { name: 'AbortError' });
});

test('proof cancellation, write error and invalid bytes preserve existing output', async t => {
  const { root } = await manuscript(t);
  const file = path.join(root, 'proof.html');
  const original = Buffer.from([0, 255, 42]);
  await fs.writeFile(file, original);
  for (const reason of ['cancel', 'write', 'invalid']) {
    const controller = new AbortController();
    const exporter = {
      render: () => reason === 'write' ? 123 : 'new',
      validate(bytes) {
        assert.equal(bytes.toString(), 'new');
        if (reason === 'cancel') controller.abort();
        return reason !== 'invalid';
      }
    };
    await assert.rejects(saveExport(file, 'body', exporter, controller.signal),
      reason === 'cancel' ? { name: 'AbortError' } : reason === 'write' ? { code: 'ERR_INVALID_ARG_TYPE' } : /Invalid manuscript/);
    assert.deepEqual(await fs.readFile(file), original);
  }
  assert.ok(!(await fs.readdir(root)).some(name => name.endsWith('.tmp')));
  const handlers = {};
  const book = { key: 'session' };
  let allow = false;
  const dialog = {
    showSaveDialog: async () => ({ filePath: file.slice(0, -5) }),
    showMessageBox: async () => ({ response: Number(allow) })
  };
  registerExport((name, fn) => { handlers[name] = fn; }, dialog, { showItemInFolder() {} }, () => book);
  const save = handlers['compile:proof'];
  assert.equal(await save('session', 'new'), false);
  assert.deepEqual(await fs.readFile(file), original);
  allow = true;
  assert.equal(await save('session', '<script>'), true);
  assert.equal(await fs.readFile(file, 'utf8'), adapter.render('<script>'));
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /<script>/);
});
