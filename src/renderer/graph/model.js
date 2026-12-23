// What the graph shows: nodes and edges built from the book. No DOM needed.
// A 'link' edge is in the data (attached, contained, tagged, related); a 'mention' edge only means
// a name was found in the text. A pair that is already linked never gets a mention edge as well.
(() => {
  'use strict';
  const TYPES = [
    ['chapter', 'Chapters'], ['scene', 'Scenes'], ['character', 'Characters'], ['place', 'Places'],
    ['note', 'Notes'], ['tag', 'Tags'], ['family', 'Families']
  ];
  const key = (type, id) => type + ':' + id;

  // mentions: Map(source node key -> [target node keys])
  function build(data, mentions) {
    const nodes = [], byKey = new Map(), edges = [], pairs = new Map();
    const node = (type, id, label, color) => {
      const n = { key: key(type, id), type, id, label, color: color || '' };
      nodes.push(n);
      byKey.set(n.key, n);
    };
    const pairOf = (a, b) => (a < b ? a + ' ' + b : b + ' ' + a);
    const edge = (a, b, kind, label) => {
      if (a === b || !byKey.has(a) || !byKey.has(b)) return;
      const p = pairOf(a, b), had = pairs.get(p);
      if (had) {
        if (label && !had.label.split(', ').includes(label)) had.label = had.label ? had.label + ', ' + label : label;
        return;
      }
      const e = { a, b, kind, label: label || '' };
      pairs.set(p, e);
      edges.push(e);
    };
    const name = (e, one) => (e.name || '').trim() || 'Unnamed ' + one;
    const chapters = data.chapters || [];
    chapters.forEach((c, i) => {
      node('chapter', c.id, (c.title || '').trim() || `Chapter ${i + 1}`);
      for (const s of c.scenes) node('scene', s.id, (s.title || '').trim() || 'Untitled scene');
    });
    const ENTITIES = [['characters', 'character'], ['places', 'place'], ['notes', 'note'], ['tags', 'tag']];
    for (const [kind, one] of ENTITIES) for (const e of data[kind] || []) node(one, e.id, name(e, one), kind === 'tags' ? e.color : '');
    for (const f of data.families || []) node('family', f.id, (f.name || '').trim() || 'Unnamed family', f.color);

    for (const c of chapters) for (const s of c.scenes) {
      const me = key('scene', s.id);
      edge(key('chapter', c.id), me, 'link');
      for (const id of s.characters || []) edge(me, key('character', id), 'link');
      for (const id of s.places || []) edge(me, key('place', id), 'link');
      for (const id of s.noteIds || []) edge(me, key('note', id), 'link');
      for (const id of s.tags || []) edge(me, key('tag', id), 'link');
    }
    for (const [kind, one] of ENTITIES) if (one !== 'tag') {
      for (const e of data[kind] || []) for (const id of e.tags || []) edge(key(one, e.id), key('tag', id), 'link');
    }
    const relName = new Map((data.relationTypes || []).map((t) => [t.id, t.name]));
    for (const f of data.families || []) {
      for (const m of f.members) edge(key('family', f.id), key('character', m.id), 'link');
      for (const l of f.links) edge(key('character', l.from), key('character', l.to), 'link', relName.get(l.type) || 'related');
    }
    for (const [from, tos] of mentions || []) for (const to of tos) edge(from, to, 'mention');
    return { nodes, edges, byKey };
  }

  function adjacency(edges) {
    const out = new Map();
    const add = (a, b) => { if (!out.has(a)) out.set(a, new Set()); out.get(a).add(b); };
    for (const e of edges) { add(e.a, e.b); add(e.b, e.a); }
    return out;
  }

  // The part of the graph to draw: hidden types and (optionally) mentions removed, then, for a local
  // graph, only what is within `depth` steps of `center`. The center stays even if its type is hidden.
  function view(graph, { hidden = new Set(), mentions = true, center = '', depth = 1 } = {}) {
    const local = !!center && graph.byKey.has(center);
    let nodes = graph.nodes.filter((n) => !hidden.has(n.type) || (local && n.key === center));
    const shown = new Set(nodes.map((n) => n.key));
    let edges = graph.edges.filter((e) => (mentions || e.kind === 'link') && shown.has(e.a) && shown.has(e.b));
    if (local) {
      const near = adjacency(edges), keep = new Set([center]);
      let ring = [center];
      for (let d = 0; d < depth; d++) {
        const next = [];
        for (const k of ring) for (const o of near.get(k) || []) if (!keep.has(o)) { keep.add(o); next.push(o); }
        ring = next;
      }
      nodes = nodes.filter((n) => keep.has(n.key));
      edges = edges.filter((e) => keep.has(e.a) && keep.has(e.b));
    }
    return { nodes, edges };
  }

  function search(nodes, query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const rank = (n) => { const l = n.label.toLowerCase(); return l === q ? 0 : l.startsWith(q) ? 1 : l.includes(q) ? 2 : 3; };
    return nodes.map((n) => [rank(n), n]).filter(([r]) => r < 3)
      .sort((a, b) => a[0] - b[0] || a[1].label.localeCompare(b[1].label)).map(([, n]) => n);
  }

  const api = { TYPES, key, build, view, adjacency, search };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.emw.graphModel = api;
})();
