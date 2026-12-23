'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/renderer/family-layout');

const people = (ids) => ids.split(' ').map((id, i) => ({ id, x: ((i * 7) % 11) * 40, gen: 0 }));
let n = 0;
const link = (from, to, type) => ({ id: 'l' + ++n, from, to, type });
const wed = (a, b) => link(a, b, 'spouse');
const kid = (child, ...ps) => ps.map((p) => link(p, child, 'parent'));
const place = (members, links) => new Map(L.layout(members, links).map((p) => [p.id, p]));
const routes = (P, links) => L.parentRoutes(P, links);
const route = (r, child) => r.parents.filter((p) => p.child === child);

// No two people share a spot, and no parent line runs through a picture or name.
function checkClear(P, r) {
  const all = [...P.values()];
  for (const a of all) for (const b of all) if (a !== b && a.gen === b.gen) assert.ok(Math.abs(a.x - b.x) >= 120, `${a.id} and ${b.id} overlap`);
  for (const path of r.parents) {
    for (let i = 1; i < path.points.length; i++) {
      const [x0, y0] = path.points[i - 1], [x1, y1] = path.points[i];
      for (const p of all) {
        if (p.id === path.child || path.parents.includes(p.id)) continue;
        const cy = L.cyOf(p.gen);
        const hit = Math.max(x0, x1) > p.x - 30 && Math.min(x0, x1) < p.x + 30 && Math.max(y0, y1) > cy - 26 && Math.min(y0, y1) < cy + 54;
        assert.ok(!hit, `line to ${path.child} runs through ${p.id}`);
      }
    }
  }
}

test('a couple and three children share one line from the middle of the spouse line', () => {
  const m = people('anna ben cara dan eve');
  const links = [wed('anna', 'ben'), ...kid('cara', 'anna', 'ben'), ...kid('dan', 'anna', 'ben'), ...kid('eve', 'anna', 'ben')];
  const P = place(m, links);
  const r = routes(P, links);
  assert.equal(r.parents.length, 3);
  assert.equal(r.done.size, 6);
  const a = P.get('anna'), b = P.get('ben');
  assert.equal(a.gen, 0);
  assert.equal(P.get('cara').gen, 1);
  const starts = new Set(r.parents.map((p) => p.points[0].join()));
  assert.equal(starts.size, 1);
  assert.deepEqual(r.parents[0].points[0], [(a.x + b.x) / 2, L.cyOf(0)]);
  assert.equal(new Set(r.parents.map((p) => p.points[1][1])).size, 1, 'one sibling bar');
  const xs = ['cara', 'dan', 'eve'].map((i) => P.get(i).x);
  assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - (a.x + b.x) / 2) <= 16, 'children centred');
  checkClear(P, r);
});

test('unmarried parents and single parents keep their own lines', () => {
  const m = people('a b c solo d');
  const links = [...kid('c', 'a', 'b'), ...kid('d', 'solo')];
  const r = routes(place(m, links), links);
  assert.equal(route(r, 'c').length, 2);
  assert.equal(route(r, 'd').length, 1);
});

test('two spouses: the middle person is between them and half-siblings stay apart', () => {
  const m = people('sue jon mia lee kit');
  const links = [wed('sue', 'jon'), wed('jon', 'mia'), ...kid('lee', 'sue', 'jon'), ...kid('kit', 'jon', 'mia')];
  const P = place(m, links);
  const order = ['sue', 'jon', 'mia'].sort((a, b) => P.get(a).x - P.get(b).x);
  assert.equal(order[1], 'jon');
  const r = routes(P, links);
  const lee = route(r, 'lee'), kit = route(r, 'kit');
  assert.equal(lee.length, 1);
  assert.equal(kit.length, 1);
  assert.notEqual(lee[0].points[0][0], kit[0].points[0][0]);
  assert.equal(P.get('lee').x < P.get('kit').x, P.get('sue').x < P.get('mia').x, 'no crossing');
  checkClear(P, r);
});

test('several generations with in-laws: no crossings through cards', () => {
  const m = people('gp gm mum uncle dadp dadm dad wife me sis cousin baby');
  const links = [wed('gp', 'gm'), ...kid('mum', 'gp', 'gm'), ...kid('uncle', 'gp', 'gm'), wed('dadp', 'dadm'), ...kid('dad', 'dadp', 'dadm'),
    wed('mum', 'dad'), ...kid('me', 'mum', 'dad'), ...kid('sis', 'mum', 'dad'), wed('uncle', 'wife'), ...kid('cousin', 'uncle', 'wife'), ...kid('baby', 'me')];
  const P = place(m, links);
  assert.deepEqual(['gp', 'mum', 'me', 'baby'].map((i) => P.get(i).gen), [0, 1, 2, 3]);
  assert.equal(P.get('dadp').gen, 0);
  for (const [a, b] of [['gp', 'gm'], ['mum', 'dad'], ['uncle', 'wife'], ['dadp', 'dadm']]) assert.ok(Math.abs(P.get(a).x - P.get(b).x) <= 200, a + ' beside ' + b);
  checkClear(P, routes(P, links));
});

test('unrelated families are spaced apart and never interleaved', () => {
  const m = people('a b c x y z lone');
  const links = [wed('a', 'b'), ...kid('c', 'a', 'b'), wed('x', 'y'), ...kid('z', 'x', 'y')];
  const P = place(m, links);
  const span = (ids) => [Math.min(...ids.map((i) => P.get(i).x)), Math.max(...ids.map((i) => P.get(i).x))];
  const one = span(['a', 'b', 'c']), two = span(['x', 'y', 'z']), lone = P.get('lone').x;
  assert.ok(one[1] + 200 <= two[0] || two[1] + 200 <= one[0]);
  assert.ok(lone >= Math.max(one[1], two[1]) + 200);
});

test('contradictory and missing links do not hang, throw or change the input', () => {
  const m = people('a b c');
  const links = [link('a', 'b', 'parent'), link('b', 'a', 'parent'), wed('a', 'c'), link('a', 'c', 'parent'), link('a', 'gone', 'parent'), link('c', 'c', 'sibling')];
  const before = JSON.stringify([m, links]);
  const P = place(m, links);
  assert.equal(P.size, 3);
  assert.ok([...P.values()].every((p) => Number.isFinite(p.x) && p.gen >= 0 && p.gen <= 40));
  routes(P, links);
  assert.equal(JSON.stringify([m, links]), before);
});

test('a parent two generations up routes round the person in between', () => {
  const P = new Map([['g', { id: 'g', x: 0, gen: 0 }], ['mid', { id: 'mid', x: 0, gen: 1 }], ['k', { id: 'k', x: 0, gen: 2 }]]);
  const links = kid('k', 'g');
  checkClear(new Map([['g', P.get('g')], ['k', P.get('k')], ['mid', { id: 'mid', x: 0, gen: 1 }]]), routes(P, links));
});

test('a large random tree arranges without overlaps', () => {
  let seed = 5;
  const rnd = (k) => { seed = (seed * 48271) % 2147483647; return seed % k; };
  const ids = [], links = [];
  let prev = [];
  for (let g = 0; g < 4; g++) {
    const row = [];
    const count = 4 + g * 3;
    for (let i = 0; i < count; i++) {
      const id = `g${g}p${i}`;
      ids.push(id);
      row.push(id);
      if (prev.length) { const c = rnd(prev.length / 2 | 0); links.push(...kid(id, prev[c * 2], prev[c * 2 + 1])); }
    }
    for (let i = 0; i + 1 < count; i += 2) links.push(wed(row[i], row[i + 1]));
    prev = row;
  }
  const t = Date.now();
  const P = place(people(ids.join(' ')), links);
  assert.ok(Date.now() - t < 3000);
  for (const a of P.values()) for (const b of P.values()) if (a !== b && a.gen === b.gen) assert.ok(Math.abs(a.x - b.x) >= 120);
});
