// Finding character and place names in text. The inspector and the graph share this one matcher,
// so what is "detected" is the same in both. No DOM needed.
//
// A character matches on: their full name, any alias, or any single capitalised part of
// their name ("John" for "John MC"). Single words must match capitalisation exactly, so a
// character called "Mage" isn't found in every "mage". Longer names and aliases ignore case.
// If a part is shared (two Nightrichs), it only counts for whoever was also named in full.
(() => {
  'use strict';
  const STOP = new Set(['the', 'of', 'and', 'von', 'van', 'der', 'den', 'sir', 'lord', 'lady', 'mr', 'mrs', 'ms', 'dr', 'miss']);

  // Smart text turns ' and " into curly marks; names are stored with straight ones (O'Brien),
  // so compare on straight punctuation or detection would silently stop working.
  const straight = (s) => s.replace(/[\u2018\u2019\u201A\u2039\u203A]/g, "'").replace(/[\u201C\u201D\u201E\u00AB\u00BB]/g, '"');

  // Changes whenever the matcher built from this list would.
  const signature = (list) => list.map((e) => `${e.id}|${e.name}|${(e.aliases || []).join('~')}`).join('\n');

  function build(list) {
    const entries = new Map();   // token -> { strong:Set, weak:Set, multi }
    const add = (token, id, strong) => {
      const multi = /\s/.test(token);
      const key = multi ? token.toLowerCase().replace(/\s+/g, ' ') : token;
      if (!entries.has(key)) entries.set(key, { strong: new Set(), weak: new Set(), multi, token });
      entries.get(key)[strong ? 'strong' : 'weak'].add(id);
    };
    for (const e of list) {
      const name = straight((e.name || '').trim());
      if (name.length >= 2) add(name, e.id, true);
      for (const a of e.aliases || []) if (straight(a).trim().length >= 2) add(straight(a).trim(), e.id, true);
      const words = name.split(/\s+/);
      if (words.length > 1) {
        for (const w of words) {
          const clean = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
          if (clean.length >= 3 && !STOP.has(clean.toLowerCase()) && /^\p{Lu}/u.test(clean)) add(clean, e.id, false);
        }
      }
    }
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const edge = (body) => `(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`;
    const byLen = (a, b) => b.length - a.length;
    const multi = [...entries.values()].filter((x) => x.multi).map((x) => x.token).sort(byLen);
    const single = [...entries.values()].filter((x) => !x.multi).map((x) => x.token).sort(byLen);
    return {
      entries,
      ci: multi.length ? new RegExp(edge(multi.map(esc).join('|')), 'giu') : null,
      cs: single.length ? new RegExp(edge(single.map(esc).join('|')), 'gu') : null
    };
  }

  // [{ id, count, first, maybe }] in order of first appearance.
  function detect(m, text) {
    if (!text.trim()) return [];
    text = straight(text);
    const hits = [];   // { entry, index }
    for (const re of [m.ci, m.cs]) {
      if (!re) continue;
      re.lastIndex = 0;
      for (let r = re.exec(text); r; r = re.exec(text)) {
        const key = /\s/.test(r[0]) ? r[0].toLowerCase().replace(/\s+/g, ' ') : r[0];
        const entry = m.entries.get(key);
        if (entry) hits.push({ entry, index: r.index });
      }
    }
    const confident = new Set();
    for (const h of hits) if (h.entry.strong.size) h.entry.strong.forEach((id) => confident.add(id));
    const found = new Map();
    const note = (id, index, maybe) => {
      const f = found.get(id) || { id, count: 0, first: index, maybe: true };
      f.count++;
      f.first = Math.min(f.first, index);
      if (!maybe) f.maybe = false;
      found.set(id, f);
    };
    for (const { entry, index } of hits) {
      if (entry.strong.size) { entry.strong.forEach((id) => note(id, index, false)); continue; }
      const ids = [...entry.weak];
      const sure = ids.filter((id) => confident.has(id));
      if (sure.length) sure.forEach((id) => note(id, index, false));
      else if (ids.length === 1) ids.forEach((id) => note(id, index, false));
      else ids.forEach((id) => note(id, index, true));
    }
    return [...found.values()].sort((a, b) => a.first - b.first);
  }

  const api = { build, detect, signature };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.emw.names = api;
})();
