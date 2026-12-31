'use strict';
const assert = require('node:assert/strict');
const graph = require('../src/renderer/graph/model');
global.window = { emw: {} };
require('../src/renderer/store');
const list = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const entities = prefix => list(2500, i => ({ id: prefix+i, name: prefix+' '+i }));
const fixture = {
  characters: entities('c'), places: entities('p'),
  chapters: list(1000, i => ({ id: 'chapter'+i, scenes: list(10, j => {
    const k = i*10+j;
    return { id: 's'+k, characters: ['c'+(k%2500), 'c'+((k+1)%2500)], places: ['p'+(k%2500)] };
  }) }))
};
const timings = { load: [], graph: [] };
for (let i = 0; i < 6; i++) {
  const input = structuredClone(fixture);
  const start = performance.now();
  const book = window.emw.store.load(input);
  const loaded = performance.now();
  const model = graph.build(book, new Map());
  const end = performance.now();
  assert.equal(model.nodes.length, 16000);
  assert.equal(model.edges.length, 40000);
  if (i) {
    timings.load.push(loaded-start);
    timings.graph.push(end-loaded);
  }
}
for (const [name, samples] of Object.entries(timings)) {
  console.log(name, 'median ms', Math.round(samples.sort((a,b) => a-b)[2]));
}

const { bodyFor } = require('../src/content');
const { textOfHtml } = require('../src/renderer/history/text');
const manuscript = ('<p>' + 'word '.repeat(100) + '</p>').repeat(5000);
const image = '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=">';
const illustrated = ('<p>Caption</p>' + image).repeat(10000);
for (const [name, html, count] of [['manuscript', manuscript, 500000], ['illustrated', illustrated, 10000]]) {
  const samples = [];
  for (let i = 0; i < 6; i++) {
    const start = performance.now();
    const clean = bodyFor('scene', html);
    const text = textOfHtml(clean);
    if (i) samples.push(performance.now()-start);
    assert.equal(text.trim().split(/\s+/).length, count);
    if (html === illustrated) assert.equal(clean.split('<img').length-1, count);
  }
  console.log(name, 'sanitize + history text median ms', Math.round(samples.sort((a,b) => a-b)[2]));
}
