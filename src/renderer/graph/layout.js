// Force-directed layout with Barnes-Hut repulsion. No DOM, no randomness. The caller runs tick()
// for as long as it likes each frame and stops when settled() is true.
(() => {
  'use strict';
  const REPEL = 260, LENGTH = 70, GRAVITY = 0.03, DAMP = 0.6, THETA2 = 0.81, MIN = 0.001;
  const DECAY = 1 - Math.pow(MIN, 1 / 260);   // about 260 ticks from a cold start to rest

  // prev: Map(key -> {x, y}) of where nodes were last time, so a change moves little.
  function create(nodes, edges, prev = new Map()) {
    const n = nodes.length;
    const x = new Float64Array(n), y = new Float64Array(n), vx = new Float64Array(n), vy = new Float64Array(n);
    const index = new Map(nodes.map((d, i) => [d.key, i]));
    // A force tick alone exceeds the frame budget at this scale. Walk neighbours
    // in book order and fold the walk into rows so related items stay close.
    if (n > 3000 || edges.length > 12000) {
      const adj = Array.from({ length: n }, () => []);
      for (const e of edges) {
        const a = index.get(e.a), b = index.get(e.b);
        if (a === undefined || b === undefined) continue;
        adj[a].push(b);
        adj[b].push(a);
      }
      const width = Math.ceil(Math.sqrt(n * 1.5));
      const seen = new Uint8Array(n);
      let slot = 0;
      for (let root = 0; root < n; root++) {
        if (seen[root]) continue;
        const pending = [root];
        while (pending.length) {
          const i = pending.pop();
          if (seen[i]) continue;
          seen[i] = 1;
          const row = Math.floor(slot / width), col = slot++ % width;
          x[i] = (row % 2 ? width - col - 1 : col) * 48;
          y[i] = row * 48;
          for (const j of adj[i]) if (!seen[j]) pending.push(j);
        }
      }
      return {
        x, y, index, overview: true, settled: () => true,
        tick() {}, reheat() {},
        hold(i, px, py) { if (i >= 0) { x[i] = px; y[i] = py; } },
        // Do not seed a small local force layout with distant grid positions.
        positions: (into = new Map()) => into
      };
    }
    const links = edges.map((e) => [index.get(e.a), index.get(e.b), e.kind === 'mention' ? 0.4 : 1])
      .filter(([a, b]) => a !== undefined && b !== undefined);
    const degree = new Uint32Array(n);
    for (const [a, b] of links) { degree[a]++; degree[b]++; }

    const placed = new Uint8Array(n);
    let known = 0;
    nodes.forEach((d, i) => { const p = prev.get(d.key); if (p) { x[i] = p.x; y[i] = p.y; placed[i] = 1; known++; } });
    // A new node starts beside a neighbour that already has a place, otherwise on a spiral.
    const beside = new Int32Array(n).fill(-1);
    for (const [a, b] of links) {
      if (placed[a] && !placed[b]) beside[b] = a;
      if (placed[b] && !placed[a]) beside[a] = b;
    }
    nodes.forEach((d, i) => {
      if (placed[i]) return;
      const t = i * 2.399963229728653, from = beside[i];
      const r = from >= 0 ? 30 : 22 * Math.sqrt(i + 1);
      x[i] = (from >= 0 ? x[from] : 0) + r * Math.cos(t);
      y[i] = (from >= 0 ? y[from] : 0) + r * Math.sin(t);
    });
    let alpha = !n ? 0 : known === n ? 0.08 : known > n / 2 ? 0.3 : 1;

    // Quadtree in flat arrays. A cell holds its mass, centre of mass and either four children or one point.
    function buildTree() {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < n; i++) { x0 = Math.min(x0, x[i]); x1 = Math.max(x1, x[i]); y0 = Math.min(y0, y[i]); y1 = Math.max(y1, y[i]); }
      const cell = (size) => ({ size, m: 0, cx: 0, cy: 0, kids: null, i: -1 });
      const root = cell(Math.max(x1 - x0, y1 - y0) + 1);
      const insert = (c, ox, oy, i, depth) => {
        c.cx = (c.cx * c.m + x[i]) / (c.m + 1);
        c.cy = (c.cy * c.m + y[i]) / (c.m + 1);
        c.m++;
        if (c.m === 1) { c.i = i; return; }
        if (depth > 24) return;   // points on top of each other just add weight
        const half = c.size / 2;
        const put = (j) => {
          const right = x[j] >= ox + half ? 1 : 0, low = y[j] >= oy + half ? 1 : 0, q = right + 2 * low;
          if (!c.kids[q]) c.kids[q] = cell(half);
          insert(c.kids[q], ox + right * half, oy + low * half, j, depth + 1);
        };
        if (!c.kids) { c.kids = [null, null, null, null]; put(c.i); c.i = -1; }
        put(i);
      };
      for (let i = 0; i < n; i++) insert(root, x0, y0, i, 0);
      return root;
    }

    function repel(root, i) {
      const stack = [root];
      while (stack.length) {
        const c = stack.pop();
        if (c.i === i && c.m === 1) continue;
        let dx = x[i] - c.cx, dy = y[i] - c.cy, d2 = dx * dx + dy * dy;
        if (c.kids && c.size * c.size > THETA2 * d2) { for (const k of c.kids) if (k) stack.push(k); continue; }
        if (d2 < 1) { dx = Math.cos(i); dy = Math.sin(i); d2 = 1; }
        const f = (REPEL * c.m * alpha) / Math.max(d2, 100);
        vx[i] += dx * f;
        vy[i] += dy * f;
      }
    }

    let held = -1;
    function tick() {
      if (!n) return;
      alpha += -alpha * DECAY;
      const root = buildTree();
      for (let i = 0; i < n; i++) repel(root, i);
      for (const [a, b, w] of links) {
        const dx = x[b] + vx[b] - x[a] - vx[a], dy = y[b] + vy[b] - y[a] - vy[a];
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const k = ((d - LENGTH) / d) * alpha * (w / Math.min(degree[a], degree[b]));
        const bias = degree[a] / (degree[a] + degree[b]);
        vx[b] -= dx * k * bias; vy[b] -= dy * k * bias;
        vx[a] += dx * k * (1 - bias); vy[a] += dy * k * (1 - bias);
      }
      for (let i = 0; i < n; i++) {
        vx[i] -= x[i] * GRAVITY * alpha; vy[i] -= y[i] * GRAVITY * alpha;
        if (i === held) { vx[i] = vy[i] = 0; continue; }
        vx[i] *= DAMP; vy[i] *= DAMP;
        x[i] += Math.max(-50, Math.min(50, vx[i])); y[i] += Math.max(-50, Math.min(50, vy[i]));
      }
    }

    return {
      x, y, index, tick,
      settled: () => alpha < MIN,
      reheat: (a = 0.3) => { alpha = Math.max(alpha, a); },
      hold(i, px, py) { held = i; if (i >= 0) { x[i] = px; y[i] = py; } },
      positions: (into = new Map()) => { nodes.forEach((d, i) => into.set(d.key, { x: x[i], y: y[i] })); return into; }
    };
  }

  const api = { create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.emw.graphLayout = api;
})();
