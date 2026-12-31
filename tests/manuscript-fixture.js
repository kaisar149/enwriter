'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { setup } = require('./helpers');

// Handwritten body-only expectations, independent of the book and HTML parsers.
const expected = [
  ['port', 'arrival', 'Zoë found the map.', 4],
  ['port', 'blank', '', 0],
  ['sea', 'signal', 'René raised the lantern.', 4],
  ['sea', 'crossing', 'The water shimmered.', 3],
  ['home', 'return', 'They returned together.', 3]
];
const markers = { note: 'PRIVATE_NOTE_731', deleted: 'CUT_PASSAGE_852', history: 'OLD_DRAFT_963' };
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const bodies = {
  arrival: '<p>Zoë found the <a href="https://example.org/">map</a>.<img src="' + image + '" /></p>',
  blank: '<p><br /></p>',
  signal: '<p>René <b>raised</b> the lantern.</p>',
  crossing: '<p>The water <i>shimmered</i>.</p>',
  return: '<p>They returned together.</p>'
};

async function manuscript(t) {
  const base = await setup();
  t.after(() => fs.rm(base.root, { recursive: true, force: true }));
  const h = base.launch();
  const { id } = await h['book:create']('Lantern');
  const dir = path.join(base.libDir, 'Lantern.mwt');
  const file = path.join(dir, 'book.json');
  const legacy = {
    schema: 1, title: 'Lantern',
    chapters: [
      { id: 'port', title: 'Port', dropcap: { on: true, lines: 3 }, scenes: [
        { id: 'arrival', title: 'Arrival', words: 4, notes: markers.note },
        { id: 'blank', title: 'Interlude', words: 0 },
        { id: 'signal', title: 'Signal', words: 3 }
      ] },
      { id: 'sea', title: 'Sea', scenes: [{ id: 'crossing', title: 'Crossing', words: 3 }] },
      { id: 'home', title: 'Home', scenes: [{ id: 'return', title: 'Return', words: 3 }] }
    ],
    darlings: [{ id: 'cut', kind: 'text', origin: 'manuscript', createdAt: 1,
      preview: markers.deleted, restore: { sceneId: 'arrival', offset: 0 }, payload: {} }]
  };
  await fs.writeFile(file, JSON.stringify(legacy));
  for (const [key, html] of Object.entries(bodies)) {
    await fs.writeFile(path.join(dir, 'Files', key + '.html'), key === 'signal' ? '<p>René waited alone.</p>' : html);
  }
  await fs.writeFile(path.join(dir, 'Files', 'darling-cut.html'), '<p>' + markers.deleted + '</p>');
  await h['book:open'](id);
  const index = await h['novel:load']();
  await h['chapter:write']('blank', '<p>' + markers.history + '</p>');
  await h['chapter:write']('blank', bodies.blank);
  const snapshot = async () => (await h['snapshot:create']({ force: true })).snapshot.id;
  const before = await snapshot();
  const moved = index.chapters[0].scenes.pop();
  moved.words = 4;
  index.chapters[1].scenes.unshift(moved);
  await h['index:write'](index);
  await h['chapter:write']('signal', bodies.signal);
  const after = await snapshot();
  return { ...base, h, id, dir, before, after };
}

module.exports = { manuscript, expected, markers, bodies };
