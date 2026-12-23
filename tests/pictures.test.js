'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/renderer/pictures');

test('picture names', () => {
  assert.equal(P.fileName('harbour map.png'), 'harbour map.png');
  assert.equal(P.fileName('image.png'), '', 'the clipboard name says nothing');
  assert.equal(P.cleanName('  a\n\tb  '), 'a b');
  assert.equal(P.cleanName('x'.repeat(500)).length, 120);
  assert.equal(P.nextName(new Set(['Picture 1', 'Picture 3'])), 'Picture 2');
});
