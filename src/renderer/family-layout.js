// Family tree maths with no DOM: where Auto-arrange puts people, and where the lines run.
// Used by family-canvas.js and by the tests. Nothing here changes a relationship.
(() => {
  'use strict';
  const R = 28, BAND_H = 190, SLOT = 136, BOTTOM = R + 28;   // picture radius, a generation, a node's room, pill bottom
  const cyOf = (gen) => gen * BAND_H + BAND_H / 2 - 12;
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
  const pairKey = (a, b) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

  // Who shares a line. A child whose parents include a married couple hangs from that couple; every other
  // parent keeps a line of their own. `usable(parent, child)` rejects links that cannot be drawn downwards,
  // and `together(a, b)` rejects couples that are not level.
  function parentGroups(links, usable, together = () => true) {
    const married = new Set(links.filter((l) => l.type === 'spouse').map((l) => pairKey(l.from, l.to)));
    const byChild = new Map();
    for (const l of links) if (l.type === 'parent' && usable(l.from, l.to)) push(byChild, l.to, l);
    const groups = new Map();
    const add = (parents, child, ls) => {
      const key = parents.join('\n');
      if (!groups.has(key)) groups.set(key, { key, parents, children: [] });
      groups.get(key).children.push({ id: child, links: ls });
    };
    for (const [child, ls] of byChild) {
      const left = [...ls].sort((a, b) => (a.from < b.from ? -1 : 1));
      while (left.length) {
        const a = left.shift();
        const i = left.findIndex((b) => married.has(pairKey(a.from, b.from)) && together(a.from, b.from));
        if (i < 0) add([a.from], child, [a]);
        else { const [b] = left.splice(i, 1); add([a.from, b.from], child, [a, b]); }
      }
    }
    return [...groups.values()];
  }

  // ---- auto-arrange --------------------------------------------------------------------------------
  // Each unconnected family is laid out on its own and set beside the others, so they never mix.
  function layout(members, links, { halfW = () => 60, genMax = 40 } = {}) {
    const byId = new Map(members.map((m) => [m.id, m]));
    const real = links.filter((l) => byId.has(l.from) && byId.has(l.to) && l.from !== l.to);
    const adj = new Map(members.map((m) => [m.id, []]));
    for (const l of real) { adj.get(l.from).push(l.to); adj.get(l.to).push(l.from); }
    const seen = new Set();
    const comps = [];
    for (const m of [...members].sort((a, b) => a.x - b.x)) {
      if (seen.has(m.id)) continue;
      const ids = [m.id];
      seen.add(m.id);
      for (let i = 0; i < ids.length; i++) for (const n of adj.get(ids[i])) if (!seen.has(n)) { seen.add(n); ids.push(n); }
      comps.push(ids);
    }
    // Linked families first, left to right as they are now; people with no links after them.
    comps.sort((a, b) => (a.length === 1) - (b.length === 1) || mean(a.map((i) => byId.get(i).x)) - mean(b.map((i) => byId.get(i).x)));

    const out = [];
    let right = 0;
    comps.forEach((ids) => {
      const inComp = new Set(ids);
      const placed = layoutOne(ids.map((id) => byId.get(id)), real.filter((l) => inComp.has(l.from)), halfW, genMax);
      const min = Math.min(...placed.map((p) => p.x - halfW(p.id)));
      const max = Math.max(...placed.map((p) => p.x + halfW(p.id)));
      const shift = out.length ? right + SLOT - min : -min;
      for (const p of placed) out.push({ id: p.id, x: p.x + shift, gen: p.gen });
      right = max + shift;
    });
    const mid = out.length ? (Math.min(...out.map((p) => p.x)) + Math.max(...out.map((p) => p.x))) / 2 : 0;
    return out.map((p) => ({ id: p.id, x: Math.round((p.x - mid) / 8) * 8, gen: p.gen }));
  }

  function generations(members, links, genMax) {
    const uf = new Map(members.map((m) => [m.id, m.id]));
    const find = (i) => { while (uf.get(i) !== i) { uf.set(i, uf.get(uf.get(i))); i = uf.get(i); } return i; };
    for (const l of links) if (l.type === 'spouse' || l.type === 'sibling') uf.set(find(l.to), find(l.from));
    const kids = new Map(members.map((m) => [find(m.id), new Set()]));
    for (const l of links) if (l.type === 'parent' && find(l.from) !== find(l.to)) kids.get(find(l.from)).add(find(l.to));
    // A loop in the data ("A is parent of B is parent of A") is cut where it closes.
    const state = new Map();
    const order = [];
    const visit = (n) => {
      state.set(n, 1);
      for (const c of [...kids.get(n)]) {
        if (state.get(c) === 1) kids.get(n).delete(c);
        else if (!state.has(c)) visit(c);
      }
      state.set(n, 2);
      order.unshift(n);
    };
    for (const n of kids.keys()) if (!state.has(n)) visit(n);
    const gen = new Map(order.map((n) => [n, 0]));
    for (const n of order) for (const c of kids.get(n)) gen.set(c, Math.min(genMax, Math.max(gen.get(c), gen.get(n) + 1)));
    // Then bring people down to just above their children (the parents of someone who married in).
    for (const n of [...order].reverse()) {
      if (kids.get(n).size) gen.set(n, Math.max(gen.get(n), Math.min(...[...kids.get(n)].map((c) => gen.get(c))) - 1));
    }
    const low = Math.min(...gen.values());
    return new Map(members.map((m) => [m.id, gen.get(find(m.id)) - low]));
  }

  // Partners in one row stand together, with a person who has several partners between them.
  function couples(row, spouses) {
    const left = new Set(row);
    const units = [];
    const degree = (id) => (spouses.get(id) || []).filter((s) => row.includes(s)).length;
    for (const start of [...row].sort((a, b) => degree(b) - degree(a))) {
      if (!left.delete(start)) continue;
      const chain = [start];
      const grow = (from, toRight) => {
        for (const s of spouses.get(from) || []) {
          if (!left.delete(s)) continue;
          if (toRight) chain.push(s); else chain.unshift(s);
          grow(s, toRight);
        }
      };
      let toRight = true;
      for (const s of spouses.get(start) || []) {
        if (!left.delete(s)) continue;
        if (toRight) chain.push(s); else chain.unshift(s);
        grow(s, toRight);
        toRight = !toRight;
      }
      units.push(chain);
    }
    return units;
  }

  function layoutOne(members, links, halfW, genMax) {
    const gen = generations(members, links, genMax);
    const curX = new Map(members.map((m) => [m.id, m.x]));
    const spouses = new Map();
    for (const l of links) if (l.type === 'spouse') { push(spouses, l.from, l.to); push(spouses, l.to, l.from); }
    const groups = parentGroups(links, (p, c) => gen.get(p) < gen.get(c), (a, b) => gen.get(a) === gen.get(b));
    const byX = [...members].sort((a, b) => curX.get(a.id) - curX.get(b.id)).map((m) => m.id);
    let rows = [];
    for (const id of byX) (rows[gen.get(id)] = rows[gen.get(id)] || []).push(id);
    rows = Array.from(rows, (r) => couples(r || [], spouses));

    // Order within rows: repeatedly sort by where the relatives are, and keep the order with fewest crossings.
    const index = () => { const at = new Map(); rows.forEach((r) => r.flat().forEach((id, i, all) => at.set(id, i - (all.length - 1) / 2))); return at; };
    const score = () => {
      const at = index();
      const edges = [];
      for (const g of groups) for (const c of g.children) edges.push({ p: mean(g.parents.map((p) => at.get(p))), c: at.get(c.id), g: g.key, row: gen.get(c.id) });
      let crossings = 0, length = 0;
      edges.forEach((a, i) => {
        length += Math.abs(a.p - a.c);
        for (let j = i + 1; j < edges.length; j++) { const b = edges[j]; if (a.row === b.row && a.g !== b.g && (a.p - b.p) * (a.c - b.c) < 0) crossings++; }
      });
      // Siblings joined by a "sibling" link read better close together.
      for (const l of links) if (l.type === 'sibling' && gen.get(l.from) === gen.get(l.to)) length += Math.abs(at.get(l.from) - at.get(l.to)) / 4;
      return crossings * 10000 + length;
    };
    const sortRow = (r, down) => {
      const at = index();
      const keys = new Map(rows[r].map((unit, i) => {
        const near = [];
        for (const g of groups) {
          const kids = g.children.filter((c) => unit.includes(down ? c.id : null));
          if (down) kids.forEach(() => near.push(mean(g.parents.map((p) => at.get(p)))));
          else if (g.parents.some((p) => unit.includes(p))) g.children.forEach((c) => near.push(at.get(c.id)));
        }
        return [unit, near.length ? mean(near) : at.get(unit[0]) + i * 1e-6];
      }));
      rows[r].sort((a, b) => keys.get(a) - keys.get(b));
    };
    const snapshot = () => rows.map((r) => r.map((u) => [...u]));
    let best = snapshot(), bestScore = score();
    const keep = () => { const s = score(); if (s < bestScore - 1e-9) { bestScore = s; best = snapshot(); return true; } return false; };
    for (let pass = 0; pass < 6; pass++) {
      const down = pass % 2 === 0;
      for (let i = 0; i < rows.length; i++) sortRow(down ? i : rows.length - 1 - i, down);
      keep();
    }
    rows = best.map((r) => r.map((u) => [...u]));
    for (let pass = 0; pass < 4; pass++) {
      let improved = false;
      for (const row of rows) {
        for (let i = 0; i < row.length; i++) {
          if (row[i].length > 1) { row[i].reverse(); if (keep()) improved = true; else row[i].reverse(); }
          if (i + 1 < row.length) {
            [row[i], row[i + 1]] = [row[i + 1], row[i]];
            if (keep()) improved = true; else [row[i], row[i + 1]] = [row[i + 1], row[i]];
          }
        }
      }
      if (!improved) break;
    }

    // Horizontal positions: each couple wants to sit under its parents (going down) or over its
    // children (going up), and the row is packed as close to that as it can be without overlapping.
    const parentKey = new Map();
    for (const g of groups) for (const c of g.children) push(parentKey, c.id, g.key);
    const units = rows.map((r) => r.map((ids) => {
      const off = [0];
      for (let i = 1; i < ids.length; i++) off.push(off[i - 1] + Math.max(SLOT, 2 * Math.max(halfW(ids[i - 1]), halfW(ids[i])) + 16));
      return { ids, off, x: 0, want: null };
    }));
    const xOf = new Map();
    const setX = (u) => u.ids.forEach((id, i) => xOf.set(id, u.x + u.off[i]));
    const sharesParents = (a, b) => a.ids.some((i) => (parentKey.get(i) || []).some((k) => b.ids.some((j) => (parentKey.get(j) || []).includes(k))));
    const pack = (row) => {
      let total = 0;
      const offs = row.map((u, i) => {
        if (i) {
          const p = row[i - 1], a = p.ids[p.ids.length - 1], b = u.ids[0];
          total += p.off[p.off.length - 1] + Math.max(SLOT, halfW(a) + halfW(b) + 24) + (sharesParents(p, u) ? 0 : 40);
        }
        return total;
      });
      const blocks = [];
      row.forEach((u, i) => {
        const weight = u.want == null ? 1e-4 : 1;
        const want = u.want == null ? (i ? u.x : 0) : u.want;
        blocks.push({ sum: (want - offs[i]) * weight, w: weight, n: 1 });
        while (blocks.length > 1) {
          const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
          if (a.sum / a.w <= b.sum / b.w) break;
          a.sum += b.sum; a.w += b.w; a.n += b.n; blocks.pop();
        }
      });
      let i = 0;
      for (const b of blocks) for (let k = 0; k < b.n; k++, i++) { row[i].x = b.sum / b.w + offs[i]; setX(row[i]); }
    };
    for (const row of units) pack(row);
    for (let pass = 0; pass < 6; pass++) {
      const down = pass % 2 === 0;
      const seq = down ? units : [...units].reverse();
      for (const row of seq) {
        for (const u of row) {
          const wants = [];
          for (const g of groups) {
            const mine = down ? g.children.filter((c) => u.ids.includes(c.id)) : [];
            if (mine.length) { const mid = mean(g.parents.map((p) => xOf.get(p))); for (const c of mine) wants.push(mid - u.off[u.ids.indexOf(c.id)]); }
            if (!down && g.parents.every((p) => u.ids.includes(p))) {
              const xs = g.children.map((c) => xOf.get(c.id));
              const centre = (Math.min(...xs) + Math.max(...xs)) / 2;
              wants.push(centre - mean(g.parents.map((p) => u.off[u.ids.indexOf(p)])));
            }
          }
          u.want = wants.length ? mean(wants) : null;
        }
        pack(row);
      }
    }
    return members.map((m) => ({ id: m.id, x: xOf.get(m.id), gen: gen.get(m.id) }));
  }

  // ---- line routing --------------------------------------------------------------------------------
  // P: Map id -> { id, x, gen }. Returns { parents: [{ child, links, parents, points }], done: Set of link ids }.
  // A parent link missing from `done` points sideways or upwards and is drawn by the canvas like any other.
  function parentRoutes(P, links, halfW = () => 60) {
    const usable = (a, b) => P.has(a) && P.has(b) && P.get(a).gen < P.get(b).gen;
    const level = (a, b) => P.get(a).gen === P.get(b).gen;
    const groups = parentGroups(links, usable, level);
    const rowOf = (gen) => [...P.values()].filter((p) => p.gen === gen);
    const free = (x, gen, skip) => rowOf(gen).every((p) => skip.includes(p.id) || Math.abs(p.x - x) >= halfW(p.id) + 4);
    const clearNear = (x, gen, skip, lo, hi) => {
      for (let k = 0; k <= 60; k++) {
        for (const c of k ? [x + k * 8, x - k * 8] : [x]) if (c >= lo && c <= hi && free(c, gen, skip)) return c;
      }
      return x;
    };

    // Where each group's line leaves its parents.
    for (const g of groups) {
      const ps = g.parents.map((id) => P.get(id)).sort((a, b) => a.x - b.x);
      g.gen = ps[0].gen;
      g.x = ps[0].x;
      g.y = cyOf(g.gen) + BOTTOM + 4;
      if (ps.length === 2) {
        const [l, r] = ps;
        const between = rowOf(g.gen).some((p) => p.x > l.x && p.x < r.x && p.id !== l.id && p.id !== r.id);
        g.x = clearNear((l.x + r.x) / 2, g.gen, [], l.x, r.x);
        g.y = cyOf(g.gen) - (between ? R + 16 : 0);   // the middle of the spouse line, or of its arc
      }
      const xs = [g.x, ...g.children.map((c) => P.get(c.id).x)];
      g.lo = Math.min(...xs);
      g.hi = Math.max(...xs);
    }

    // Sibling bars that would run into each other in the same gap get different heights.
    const lanes = new Map();
    for (const g of [...groups].sort((a, b) => a.lo - b.lo || a.x - b.x)) {
      const ends = lanes.get(g.gen) || [];
      lanes.set(g.gen, ends);
      let i = ends.findIndex((hi) => hi < g.lo - 12);
      if (i < 0) i = ends.length;
      ends[i] = g.hi;
      g.lane = i;
    }

    const parents = [];
    const done = new Set();
    for (const g of groups) {
      const n = lanes.get(g.gen).length;
      const top = cyOf(g.gen) + BOTTOM + 4, gap = cyOf(g.gen + 1) - R - 4 - top;
      const bus = Math.round(top + gap * (g.lane + 1) / (n + 1));
      for (const c of g.children) {
        const at = P.get(c.id);
        // A few pixels of grid snapping would put a kink in an otherwise straight drop.
        const d = Math.abs(at.x - g.x) <= 8 ? { ...at, x: g.x } : at;
        const ty = cyOf(d.gen) - R - 4;
        let points = [[g.x, g.y], [g.x, bus], [d.x, bus], [d.x, ty]];
        if (d.gen > g.gen + 1) {
          // Generations are skipped: run down a clear lane through the rows in between.
          let lane = g.x;
          const clear = (x) => { for (let r = g.gen + 1; r < d.gen; r++) if (!free(x, r, [c.id])) return false; return true; };
          for (let k = 1; k <= 60 && !clear(lane); k++) for (const x of [g.x + k * 12, g.x - k * 12]) if (clear(x)) { lane = x; break; }
          const low = ty - 22 - g.lane * 6;
          points = [[g.x, g.y], [g.x, bus], [lane, bus], [lane, low], [d.x, low], [d.x, ty]];
        }
        parents.push({ child: c.id, links: c.links, parents: g.parents, points });
        c.links.forEach((l) => done.add(l.id));
      }
    }
    return { parents, done };
  }

  const api = { layout, parentRoutes, parentGroups, cyOf, R, BAND_H, SLOT };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.emw.familyLayout = api;
})();
