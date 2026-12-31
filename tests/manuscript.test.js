'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { SCHEMA } = require('../src/book-schema');
const { textOfHtml } = require('../src/renderer/history/text');
const { manuscript, expected, markers, bodies } = require('./manuscript-fixture');

async function checkDraft(h) {
  const book = await h['novel:load']();
  assert.equal(book.schema, SCHEMA);
  assert.equal(book.chapters[0].dropcap.on, true);
  assert.equal(book.chapters[0].scenes[0].notes, markers.note);
  assert.equal(await h['chapter:read']('darling-cut'), '<p>' + markers.deleted + '</p>');
  assert.ok(JSON.stringify((await h['history:load']()).records).includes(markers.history));
  const rows = [];
  for (const chapter of book.chapters) {
    for (const scene of chapter.scenes) {
      const html = await h['chapter:read'](scene.id);
      assert.equal(html, bodies[scene.id]);
      rows.push([chapter.id, scene.id, textOfHtml(html), scene.words]);
    }
  }
  assert.deepEqual(rows, expected);
  assert.equal((await h['snapshot:list']()).length, 2);
}

async function contents(dir) {
  const files = {};
  for (const name of await fs.readdir(dir, { recursive: true })) {
    const file = path.join(dir, name);
    if ((await fs.stat(file)).isFile()) files[name] = await fs.readFile(file);
  }
  return files;
}

test('1.0 manuscript survives migration, move, edit, restart and independent recovery', async (t) => {
  const { h, id, dir, launch, before, after } = await manuscript(t);
  assert.notEqual(before, after);
  await h['book:close']();
  const next = launch();
  await next['book:open'](id);
  await checkDraft(next);
  const backup = await next['backup:create']();
  const summary = await next['backup:verify'](backup.id);
  assert.equal(summary.scenes, 5);
  assert.equal(summary.words, 14);
  const source = await contents(dir);
  const copy = await next['backup:restore'](backup.id);
  assert.notEqual(copy.id, id);
  assert.deepEqual(await contents(dir), source);
  await next['book:open'](copy.id);
  await checkDraft(next);
  await next['snapshot:restore'](before);
  const old = await next['novel:load']();
  assert.deepEqual(old.chapters[0].scenes.map(s => s.id), ['arrival', 'blank', 'signal']);
  assert.equal(await next['chapter:read']('signal'), '<p>René waited alone.</p>');
  await next['book:open'](id);
  await checkDraft(next);
  await next['book:close']();
});
