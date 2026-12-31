'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/renderer/presets');
const { compile, proof } = require('../src/renderer/compile-model');

test('reusable presets contain formatting only and survive a storage round trip', () => {
  const privateData = { author: 'Author', contact: 'private@example.org', front: 'Biography', included: ['scene'], order: ['ch'] };
  const preset = P.custom('custom-a', '  Review  ', { base: 'reading', spacing: '2', ...privateData });
  const records = JSON.parse(JSON.stringify([{ ...preset, ...privateData }, null, preset]));
  const loaded = P.library(records);
  assert.deepEqual(loaded.map(p => p.name), ['Standard Manuscript', 'Reading Copy', 'Reflowable Ebook', 'Review']);
  assert.deepEqual(loaded[3], preset);
  for (const key of Object.keys(privateData)) assert.ok(!Object.hasOwn(loaded[3].style, key));
  assert.equal(loaded[3].style.spacing, '2');
  assert.equal(P.layout('reading').spacing, '1.5');
  assert.throws(() => P.custom('custom-b', '  ', preset.style));
  assert.throws(() => P.custom('custom-b', 'Broken', { base: 'unknown' }));
});

test('compiled layouts keep rich emphasis while excluding print fields from ebooks', async () => {
  const html = '<p style="font-family:Arial"><b>One</b> <i>two</i></p>';
  const scenes = ['a', 'b'].map(id => ({ id, included: true }));
  const build = layout => compile([{ scenes }], { layout }, () => html, new AbortController().signal);
  const print = P.layout('standard', { paper: 'A4', spacing: '1.5', font: 'Georgia', size: 'bad' });
  assert.equal(print.size, '12');
  const first = await build(print);
  const ebook = await build({ ...print, base: 'ebook', separator: '⁂', gap: '1' });
  assert.deepEqual(ebook.layout, { base: 'ebook', heading: 'Centered', separator: '⁂', gap: '1' });
  assert.equal(proof(ebook), 'One two\n\n⁂\n\nOne two');
  assert.equal(ebook.chapters[0].scenes[0].html, html);
  assert.deepEqual(await build(print), first);
  assert.equal(first.layout.font, 'Georgia');
  assert.equal(P.layout('standard').font, 'Times New Roman');
});
