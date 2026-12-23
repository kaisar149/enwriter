'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const T = require('../src/renderer/history/text');
const M = require('../src/renderer/history/model');
const history = require('../src/history');
const { buildReport, select } = require('../src/history-report');
const { setup } = require('./helpers');

test('text is extracted with paragraph breaks only', () => {
  assert.equal(T.textOfHtml('<p>a <b>b</b>&amp;</p><p><br></p><p style="x:>">c&nbsp;d<br></p>'), 'a b&\n\nc d');
  assert.equal(T.textOfHtml('<p><br></p>'), '');
  assert.equal(T.textOfHtml('one<div>two</div>'), 'one\ntwo');
});

test('diff and apply round-trip, including random edits', () => {
  let a = 'alpha\nbeta\ngamma\ndelta';
  const bits = ['x', '\n', ' ', 'word ', '😀', ''];
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 500; i++) {
    const p = rnd(a.length + 1), q = rnd(a.length + 1);
    const b = a.slice(0, p) + bits[rnd(bits.length)] + (rnd(2) ? a.slice(p, q) : '') + a.slice(q);
    assert.equal(T.apply(a, T.diff(a, b)), b);
    a = b.slice(0, 2000);
  }
});

async function book() {
  const t = await setup();
  const h = t.launch();
  const b = await h['book:create']('Hist');
  await h['book:open'](b.id);
  const index = await h['novel:load']();
  const ch = index.chapters[0];
  ch.scenes = [{ id: 'scene-one', title: 'One', words: 0 }];
  await h['index:write'](index);
  const dir = path.join(t.libDir, 'Hist.mwt');
  const burst = (id, src, ops) => ({ id, src, t0: Date.now(), t1: Date.now(), ops });
  return { ...t, h, b, index, ch, dir, burst, log: () => history.readAll(dir) };
}
const edits = (all) => all.records.filter((r) => r.body.type === 'edit').map((r) => [r.body.src, r.body.ops]);

test('typed, pasted and unexplained changes are recorded and marked', async () => {
  const t = await book();
  await t.h['chapter:write']('scene-one', '<p>Hello</p>', [t.burst('a', 'typed', [[0, '', 'Hello']])]);
  await t.h['chapter:write']('scene-one', '<p>Hello world</p>', [t.burst('b', 'pasted', [[5, '', ' world']])]);
  await t.h['chapter:write']('scene-one', '<p>Hello world</p>', [t.burst('b', 'pasted', [[5, '', ' world']])]);   // retried save
  await t.h['chapter:write']('scene-one', '<p>Hi world</p>', []);
  const all = await t.log();
  assert.deepEqual(edits(all).map((e) => e[0]), ['typed', 'pasted', 'unattributed']);
  assert.equal(all.texts.get('scene-one'), 'Hi world');
  assert.deepEqual(all.problems, []);
});

test('outside changes, edited records and truncation are reported', async () => {
  const t = await book();
  await t.h['chapter:write']('scene-one', '<p>secret draft</p>', []);
  await t.h['book:close']();
  await fs.writeFile(path.join(t.dir, 'Files', 'scene-one.html'), '<p>swapped</p>');
  await t.h['book:open'](t.b.id);
  await t.h['novel:load']();
  let data = await t.h['history:load']();
  assert.ok(data.records.some((r) => r.body.type === 'external'));
  assert.ok(data.problems.some((p) => /outside/.test(p.text)));

  const seg = path.join(t.dir, 'History', '000000000001.jsonl');
  const lines = (await fs.readFile(seg, 'utf8')).trim().split('\n');
  await fs.writeFile(seg, lines.join('\n').replace('secret draft', 'Secret draft') + '\n');
  assert.ok((await t.log()).problems.some((p) => /changed after/.test(p.text)));

  await fs.writeFile(seg, lines.slice(0, -2).join('\n') + '\n');
  await fs.rm(path.join(t.dir, 'History', 'state.json'), { force: true });
  assert.ok((await t.log()).problems.some((p) => /head record/.test(p.text)));
  const h = t.launch();
  await h['book:open'](t.b.id);
  await h['novel:load']();
  assert.ok((await t.log()).records.some((r) => r.body.type === 'gap'));
});

test('text from before 0.8.3 is a baseline; an interrupted save is not tampering', async () => {
  const t = await book();
  await t.h['book:close']();
  await fs.rm(path.join(t.dir, 'History'), { recursive: true });
  await fs.writeFile(path.join(t.dir, 'Files', 'scene-one.html'), '<p>old words</p>');
  await t.h['book:open'](t.b.id);
  await t.h['novel:load']();
  assert.ok((await t.log()).records.some((r) => r.body.type === 'baseline' && r.body.text === 'old words'));
  await t.h['chapter:write']('scene-one', '<p>old words, new</p>', []);
  await t.h['book:close']();
  await fs.writeFile(path.join(t.dir, 'Files', 'scene-one.html'), '<p>old words</p>');   // the file write never happened
  await t.h['book:open'](t.b.id);
  await t.h['novel:load']();
  const all = await t.log();
  assert.equal(all.records.at(-1).body.type, 'interrupted');
  assert.deepEqual(all.problems, []);
});

test('long logs are compressed into segments and still verify and resume', async () => {
  const t = await book();
  const big = 'lorem ipsum '.repeat(30000);
  for (let i = 0; i < 6; i++) await t.h['chapter:write']('scene-one', `<p>${i} ${big}</p><p>${'x'.repeat(i)}</p>`, []);
  await t.h['chapter:write']('scene-one', '<p>short</p>', []);
  await t.h['chapter:write']('scene-one', `<p>${big}</p>`, []);
  await t.h['chapter:write']('scene-one', '<p>end</p>', []);
  const names = await fs.readdir(path.join(t.dir, 'History'));
  assert.ok(names.some((n) => n.endsWith('.gz')), names.join());
  await t.h['book:close']();
  await t.h['book:open'](t.b.id);
  await t.h['novel:load']();
  await t.h['chapter:write']('scene-one', '<p>end!</p>', []);
  const all = await t.log();
  assert.deepEqual(all.problems, []);
  assert.equal(all.texts.get('scene-one'), 'end!');
});

test('structure changes, snapshot restore and tracked changes', async () => {
  const t = await book();
  await t.h['chapter:write']('scene-one', '<p>the cat sat</p>', []);
  const snap = await t.h['snapshot:create']({ force: true });
  await t.h['chapter:write']('scene-one', '<p>the dog sat</p>', []);
  await t.h['snapshot:restore'](snap.snapshot.id);
  t.ch.scenes[0].title = 'Renamed';
  await t.h['index:write'](t.index);
  const all = await t.log();
  assert.ok(edits(all).some((e) => e[0] === 'restore'));
  assert.ok(all.records.some((r) => r.body.op === 'rename' && r.body.title === 'Renamed'));
  const model = M.build(all.records);
  const d = model.docs.get('scene-one');
  const segs = M.tracked(all.records, d, 0, all.records.length - 1);
  assert.equal(segs.filter((s) => s.k !== 'del').map((s) => s.t).join(''), 'the cat sat');
  assert.ok(segs.some((s) => s.k === 'del' && s.t.includes('dog')));
});

test('export leaves out unchosen chapters, and the report verifies itself', async () => {
  const t = await book();
  t.index.chapters.push({ id: 'ch-two', title: 'HIDDEN CHAPTER', scenes: [{ id: 'scene-two', title: 'HIDDEN SCENE' }] });
  await t.h['index:write'](t.index);
  await t.h['chapter:write']('scene-one', '<p>shared </script> words</p>', []);
  await t.h['chapter:write']('scene-two', '<p>HIDDEN TEXT</p>', []);
  const all = await t.log();
  const html = await buildReport({ title: 'Hist', records: all.records, head: all.head, problems: all.problems, chapterIds: [t.ch.id] });
  assert.ok(!html.includes('HIDDEN'));
  assert.ok(html.includes('shared'));
  assert.ok(select(all.records, [t.ch.id]).some((r) => r.b));

  const script = html.split('<script>')[1].split('</script>')[0];
  const data = html.split('id="data">')[1].split('</script>')[0];
  const run = (json) => {
    let seen = null;
    const window = {};
    const sandbox = { window, TextEncoder, document: { getElementById: (id) => (id === 'data' ? { textContent: json } : {}) } };
    vm.createContext(sandbox);
    vm.runInContext(script.replace(/\(function reportMain\(\)/, 'window.emw.historyPanel = (r, d) => { window.got = d; };\n(function reportMain()'), sandbox);
    seen = window.got;
    return seen;
  };
  assert.equal(run(data).integrity.problems.length, 0);
  assert.ok(run(data.replace('shared', 'Shared')).integrity.problems.length > 0);
});
