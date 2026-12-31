'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');
const { manuscript, markers } = require('./manuscript-fixture');
const { selection, compile } = require('../src/renderer/compile-model');
const { saveExport } = require('../src/export');
const { validate } = require('../src/ipc');
const docx = require('../src/docx');

test('DOCX carries the reviewed manuscript in reading order with editable styles and no private data', async t => {
  const { h } = await manuscript(t);
  const { chapters } = selection(await h['novel:load']());
  const model = await compile(chapters, { title: 'Lantern', front: 'For you', back: 'End', titles: true,
    layout: { base: 'standard' } }, h['chapter:read'], new AbortController().signal);
  model.bookTitle = 'Lantern';
  const bytes = await docx.render(model);
  assert.ok(await docx.validate(bytes));
  const zip = await JSZip.loadAsync(bytes);
  for (const entry of Object.values(zip.files)) {
    const text = await entry.async('string');
    for (const marker of Object.values(markers)) assert.ok(!text.includes(marker));
    assert.doesNotMatch(text, /data:image|waited alone/);
  }
  const xml = await zip.file('word/document.xml').async('string');
  const dom = new DOMParser().parseFromString(xml, 'application/xml');
  assert.deepEqual(Array.from(dom.getElementsByTagName('w:p'), p =>
    [p.getElementsByTagName('w:pStyle')[0].getAttribute('w:val'), p.textContent]), [
    ['Title','Lantern'], ['BodyText','For you'], ['Heading1','Port'], ['BodyText','Zoë found the map.'],
    ['Heading1','Sea'], ['BodyText','René raised the lantern.'], ['SceneBreak','#'],
    ['BodyText','The water shimmered.'], ['Heading1','Home'], ['BodyText','They returned together.'], ['BodyText','End']
  ]);
  assert.equal(dom.getElementsByTagName('w:sectPr').length, 2);
  assert.equal(dom.getElementsByTagName('w:pageBreakBefore').length, 3);
  assert.match(xml, /<w:b\/>.*raised.*<w:i\/>.*shimmered/);
  assert.match(await zip.file('word/_rels/document.xml.rels').async('string'), /https:\/\/example.org\//);
  assert.match(await zip.file('word/header1.xml').async('string'), /Lantern.* PAGE /);
});

const sample = {
  layout: { base: 'reading', paper: 'A5', start: 'Continuous', header: 'Chapter heading' },
  title: '', bookTitle: 'Lantern', front: '', back: '',
  chapters: [{ heading: 'A & B', scenes: [{ html: '<p><span style="font-weight:700"><em>É</em></span> &amp; I<br>go</p>' +
    '<p><a href="javascript:bad()">unsafe</a><a href="https://example.org/?a=1&amp;b=2">safe</a></p>' }] }]
};

test('DOCX respects print layout, line breaks, nested emphasis and link policy', async () => {
  validate('compile:docx', ['book', sample]);
  assert.throws(() => validate('compile:docx', ['book', { ...sample, chapters: [{}] }]));
  assert.throws(() => validate('compile:docx', ['book', { ...sample, layout: { base: 'ebook' } }]));
  const bytes = await docx.render(sample);
  assert.ok(await docx.validate(bytes));
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml').async('string');
  assert.match(xml, /A &amp; B.*<w:b\/><w:i\/>.*É.*&amp; I.*<w:br\/>.*go.*unsafe.*<w:hyperlink.*safe/);
  assert.match(xml, /w:w="8391"/);
  assert.doesNotMatch(xml, /pageBreakBefore|w:val="Title"/);
  const refs = await zip.file('word/_rels/document.xml.rels').async('string');
  assert.doesNotMatch(refs, /javascript/);
  assert.match(refs, /a=1&amp;b=2/);
  assert.match(await zip.file('word/styles.xml').async('string'), /Georgia.*w:line="360".*w:firstLine="360"/);
  assert.match(await zip.file('word/header1.xml').async('string'), /STYLEREF 1/);
  assert.match(await zip.file('word/footer1.xml').async('string'), / PAGE /);
});

test('broken DOCX references, XML and missing parts fail before replacement', async t => {
  const { root } = await manuscript(t);
  const file = path.join(root, 'draft.docx');
  const original = await docx.render(sample);
  await fs.writeFile(file, original);
  assert.equal(await docx.validate(original.subarray(0, 100)), false);
  for (const damage of ['link','style','part','xml','extra','type']) {
    const zip = await JSZip.loadAsync(original);
    const name = 'word/document.xml';
    const xml = await zip.file(name).async('string');
    if (damage === 'part') zip.remove('word/footer1.xml');
    if (damage === 'xml') zip.file(name, xml.slice(0, -10));
    if (damage === 'link') zip.file(name, xml.replace(/<w:hyperlink r:id="[^"]+"/, '<w:hyperlink r:id="missing"'));
    if (damage === 'extra') zip.file('word/notes.xml', markers.note);
    if (damage === 'type') {
      const types = '[Content_Types].xml';
      zip.file(types, (await zip.file(types).async('string')).replace('document.main', 'styles'));
    }
    if (damage === 'style') zip.file(name, xml.replace('BodyText', 'Unknown'));
    const exporter = { ...docx, render: () => zip.generateAsync({ type: 'nodebuffer' }) };
    await assert.rejects(saveExport(file, sample, exporter, new AbortController().signal), /Invalid manuscript/);
    assert.deepEqual(await fs.readFile(file), original);
  }
});
