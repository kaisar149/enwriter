'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
global.window = { emw: {} };
require('../src/renderer/store');

test('loading resolves IDs before legacy names and reuses newly created entities', () => {
  const book = window.emw.store.load({
    characters: [{ id: 'a', name: 'b' }, { id: 'b', name: 'Other' }],
    notes: [{ id: 'n', name: 'Keep' }],
    chapters: [{ id: 'chapter', scenes: [
      { id: 'first', characters: ['b', 'New', 'new'], noteIds: ['missing', 'n'] },
      { id: 'second', characters: ['NEW'], notes: 'Legacy text' }
    ] }]
  });
  const [first, second] = book.chapters[0].scenes;
  assert.equal(book.characters.length, 3);
  assert.deepEqual(first.characters, ['b', book.characters[2].id]);
  assert.deepEqual(second.characters, [book.characters[2].id]);
  assert.deepEqual(first.noteIds, ['n']);
  assert.deepEqual(second.noteIds, [book.notes[1].id]);
});
