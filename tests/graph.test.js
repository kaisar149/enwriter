'use strict';
const test = require('node:test');
const assert = require('node:assert');
const N = require('../src/renderer/names');
const G = require('../src/renderer/graph/model');
const L = require('../src/renderer/graph/layout');

test('large overview is stable, separates disconnected nodes and supports dragging', () => {
  const nodes = Array.from({ length: 16000 }, (_, i) => ({ key: 'n' + i }));
  const edges = [{ a: 'n0', b: 'n15999' }, { a: 'n0', b: 'missing' }];
  const layout = L.create(nodes, edges);
  assert.ok(layout.overview && layout.settled());
  assert.equal(new Set(nodes.map((_, i) => layout.x[i] + ',' + layout.y[i])).size, nodes.length);
  assert.equal(layout.x[15999], layout.x[0] + 48);
  layout.hold(0, 21, 37);
  layout.hold(-1);
  layout.reheat();
  layout.tick();
  assert.deepEqual([layout.x[0], layout.y[0]], [21, 37]);
  assert.ok(layout.settled());
  const local = L.create(nodes.slice(0, 2), [], layout.positions());
  assert.ok(!local.overview && !local.settled());
});

const book = () => ({
  chapters: [{ id: 'c1', title: '', scenes: [{ id: 's1', title: 'Arrival', characters: ['a'], places: [], noteIds: ['n'], tags: ['t'] }] }],
  characters: [{ id: 'a', name: 'Ann Vale', tags: ['t'] }, { id: 'b', name: 'Bo' }],
  places: [{ id: 'p', name: 'Harbour' }],
  notes: [{ id: 'n', name: 'Idea' }],
  tags: [{ id: 't', name: 'Sea', color: '#123456' }],
  relationTypes: [{ id: 'sibling', name: 'sibling' }],
  families: [{ id: 'f', name: 'Vale', members: [{ id: 'a' }, { id: 'b' }], links: [{ from: 'a', to: 'b', type: 'sibling' }] }]
});
const has = (g, a, b) => g.edges.find((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));

test('the graph has every kind of node and the links in the data', () => {
  const g = G.build(book(), new Map([['scene:s1', ['character:a', 'place:p', 'place:gone']]]));
  assert.deepEqual([...new Set(g.nodes.map((n) => n.type))].sort(), G.TYPES.map((t) => t[0]).sort());
  for (const [a, b] of [['chapter:c1', 'scene:s1'], ['scene:s1', 'character:a'], ['scene:s1', 'note:n'], ['scene:s1', 'tag:t'],
    ['character:a', 'tag:t'], ['family:f', 'character:b']]) assert.equal(has(g, a, b)?.kind, 'link', a + ' ' + b);
  assert.equal(has(g, 'character:a', 'character:b').label, 'sibling');
  assert.equal(has(g, 'scene:s1', 'place:p').kind, 'mention');
  assert.equal(g.edges.filter((e) => e.a === 'scene:s1' && e.b === 'character:a').length, 1, 'no mention on top of a link');
  assert.ok(!g.edges.some((e) => e.b === 'place:gone'));
});

test('filters and the local graph', () => {
  const g = G.build(book(), new Map([['scene:s1', ['place:p']]]));
  assert.ok(!G.view(g, { hidden: new Set(['tag']) }).nodes.some((n) => n.type === 'tag'));
  assert.ok(!G.view(g, { mentions: false }).edges.some((e) => e.kind === 'mention'));
  const one = G.view(g, { center: 'chapter:c1', depth: 1 }).nodes.map((n) => n.key).sort();
  assert.deepEqual(one, ['chapter:c1', 'scene:s1']);
  assert.ok(G.view(g, { center: 'chapter:c1', depth: 2 }).nodes.some((n) => n.key === 'place:p'));
  assert.ok(G.view(g, { center: 'chapter:c1', hidden: new Set(['chapter']) }).nodes.some((n) => n.key === 'chapter:c1'));
  assert.equal(G.view(g, { center: 'scene:deleted' }).nodes.length, g.nodes.length);
});

test('search puts exact and leading matches first', () => {
  const nodes = ['Joanna', 'Ann', 'Anna', 'Bo'].map((label) => ({ label }));
  assert.deepEqual(G.search(nodes, 'ann').map((n) => n.label), ['Ann', 'Anna', 'Joanna']);
  assert.deepEqual(G.search(nodes, '  '), []);
});

test('name matching: aliases, name parts, curly quotes and shared surnames', () => {
  const m = N.build([{ id: '1', name: "Rae O'Brien" }, { id: '2', name: 'Tom Nightrich', aliases: ['the Fox'] }, { id: '3', name: 'Ida Nightrich' }]);
  const found = (t) => N.detect(m, t).filter((f) => !f.maybe).map((f) => f.id).sort();
  assert.deepEqual(found('O’Brien met The Fox.'), ['1', '2']);
  assert.deepEqual(found('a Nightrich'), []);
  assert.deepEqual(found('Ida Nightrich, then Nightrich again'), ['3']);
  assert.deepEqual(found('rae'), []);
});

test('layout settles, keeps finite positions and reuses old ones', () => {
  const nodes = Array.from({ length: 1000 }, (_, i) => ({ key: 'n' + i }));
  const edges = [];
  for (let i = 1; i < 1000; i++) for (const j of [Math.floor(i / 7), (i * 13) % i || 0, (i * 31) % i || 0]) edges.push({ a: 'n' + i, b: 'n' + j, kind: 'link' });
  const l = L.create(nodes, edges);
  let ticks = 0;
  const t0 = Date.now();
  while (!l.settled() && ticks < 1000) { l.tick(); ticks++; }
  console.log(`# ${ticks} ticks, ${((Date.now() - t0) / ticks).toFixed(1)} ms each, ${edges.length} edges`);
  assert.ok(l.settled());
  assert.ok([...l.x, ...l.y].every(Number.isFinite));
  const again = L.create(nodes, edges, l.positions());
  assert.equal(again.x[500], l.x[500]);
  L.create([{ key: 'a' }, { key: 'b' }], [], new Map([['a', { x: 0, y: 0 }], ['b', { x: 0, y: 0 }]])).tick();
});
