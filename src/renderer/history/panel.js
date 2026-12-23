// The History screen itself. The app and the exported report both run this, so it only needs a DOM.
(() => {
  'use strict';
  const emw = window.emw = window.emw || {};
  const M = emw.historyModel, T = emw.historyText;
  const SOURCE = { typed: 'Typed', pasted: 'Pasted', imported: 'Imported (dragged in)', moved: 'Moved within the book', replace: 'Find and replace', restore: 'Restored', undo: 'Undo', redo: 'Redo', copied: 'Copied scene', unattributed: 'Unattributed', external: 'Changed outside enWriter', interrupted: 'Interrupted save' };
  const OPS = { create: 'Created', delete: 'Deleted', rename: 'Renamed', move: 'Moved', restore: 'Restored', existing: 'Already existed:' };

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (text, fn, cls) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; };
  const when = (t) => new Date(t).toLocaleString();
  const num = (n) => Math.round(n).toLocaleString();
  const span = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
  const clip = (s, n = 160) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

  function table(heads, rows) {
    const t = el('table', 'hs-table');
    const tr = el('tr');
    heads.forEach((h) => tr.append(el('th', '', h)));
    t.append(tr);
    for (const r of rows) { const row = el('tr'); r.forEach((c) => { const td = el('td'); if (c instanceof Node) td.append(c); else td.textContent = c; row.append(td); }); t.append(row); }
    return t;
  }

  // Long lists are drawn a page at a time.
  function paged(items, size, draw) {
    const box = el('div');
    let shown = 0;
    const more = button('Show more', () => next(), 'hs-btn');
    const next = () => { const part = items.slice(shown, shown + size); shown += part.length; box.insertBefore(draw(part), more); more.hidden = shown >= items.length; };
    box.append(more);
    next();
    return box;
  }

  function chart(series) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 800 220');
    svg.setAttribute('class', 'hs-chart');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Word count over time');
    const add = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); if (text != null) n.textContent = text; svg.append(n); };
    if (!series.length) return svg;
    let t0 = series[0][0], t1 = t0, top = 1;
    for (const [t, w] of series) { t0 = Math.min(t0, t); t1 = Math.max(t1, t); top = Math.max(top, w); }
    const x = (t) => 50 + 740 * (t1 === t0 ? 1 : (t - t0) / (t1 - t0));
    const y = (w) => 190 - 175 * (w / top);
    const step = Math.max(1, Math.ceil(series.length / 1500));
    const pts = series.filter((_, i) => i % step === 0 || i === series.length - 1);
    add('path', { d: 'M50 15V190H790', class: 'hs-axis' });
    add('path', { d: pts.map(([t, w], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)} ${y(w).toFixed(1)}`).join(''), class: 'hs-line' });
    add('text', { x: 44, y: 20, 'text-anchor': 'end' }, num(top));
    add('text', { x: 44, y: 192, 'text-anchor': 'end' }, '0');
    add('text', { x: 50, y: 210 }, new Date(t0).toLocaleDateString());
    add('text', { x: 790, y: 210, 'text-anchor': 'end' }, new Date(t1).toLocaleDateString());
    return svg;
  }

  const HONESTY = [
    'What this shows: a consistent, hash-chained record of how the text changed, with times taken from the writing computer’s clock.',
    'What it cannot prove: who was typing; that text was not written elsewhere and then retyped (or typed in by another program); or that the computer’s clock was right.',
    'The chain detects edited records, gaps and changes made outside enWriter. Someone able to run their own code could still build a whole false log, so the final hash is only an anchor once somebody else has dated it.',
    'Replay inside one burst of typing is interpolated. Text that existed before enWriter 0.8.3 has no history.'
  ];
  const DATING = [
    'Email the final hash to yourself and to an editor or friend; their mail servers date it.',
    'Post it somewhere public with a date you cannot change.',
    'Stamp it with OpenTimestamps, or with an RFC 3161 timestamp service.',
    'Have a notary or solicitor date a printed copy.',
    'Do this every week or so while writing, not only at the end.'
  ];

  emw.historyPanel = (root, data) => {
    const model = M.build(data.records);
    const records = data.records;
    const sceneName = (id) => {
      const d = model.docs.get(id);
      if (!d) return 'Untitled scene';
      return `${d.chapterTitle || 'Chapter'} › ${d.title || 'Untitled scene'}`;
    };
    const docsWithText = [...model.docs.values()].filter((d) => d.records.length);
    let stopReplay = () => {};

    const overview = (pane) => {
      const c = model.chars;
      const active = model.sessions.reduce((n, s) => n + s.active, 0);
      const stats = [['Words now', num(model.total)], ['Writing sessions', num(model.sessions.length)], ['Active writing time', span(active)],
        ['Characters typed', num(c.typed || 0)], ['Characters pasted', num(c.pasted || 0)], ['Characters imported', num(c.imported || 0)], ['Characters deleted', num(model.deleted)],
        ['Outside enWriter', num(c.external || 0)], ['Unattributed', num(c.unattributed || 0)]];
      const grid = el('div', 'hs-stats');
      for (const [k, v] of stats) { const card = el('div', 'hs-stat'); card.append(el('b', '', v), el('span', '', k)); grid.append(card); }
      pane.append(grid, el('h3', '', 'Word count'), chart(model.series));
      const none = [...model.docs.values()].filter((d) => d.noHistory);
      if (none.length) pane.append(el('h3', '', 'Text with no history'), el('p', 'hs-note', 'These scenes already had text when recording began. How that text was written is not known.'), el('p', '', none.map((d) => sceneName(d.id)).join(', ')));
    };

    const sessions = (pane) => {
      const rows = model.sessions.slice().reverse();
      if (!rows.length) pane.append(el('p', 'hs-note', 'No writing has been recorded yet.'));
      else pane.append(paged(rows, 100, (part) => table(['Started', 'Length', 'Active', 'Added', 'Removed', ''], part.map((s) => [when(s.start), span(s.end - s.start), span(s.active), num(s.ins), num(s.del),
        button('Show changes', () => show('Changes', { from: s.first, to: s.last }), 'hs-btn')]))));
    };

    const eventRow = (e) => {
      if (e.type === 'struct') return [when(e.at), `${OPS[e.op] || e.op} ${e.kind}`, e.title || 'Untitled', e.src ? 'Outside enWriter' : ''];
      if (e.type === 'baseline') return [when(e.at), 'No history', sceneName(e.doc), `${num(e.ins)} characters already there`];
      if (e.type === 'gap') return [when(e.at), 'GAP', 'Records are missing', ''];
      const what = el('div');
      if (e.insText) what.append(el('ins', '', clip(e.insText)));
      if (e.delText) what.append(el('del', '', clip(e.delText)));
      return [when(e.at), SOURCE[e.src] || e.src, sceneName(e.doc), what];
    };
    const events = (pane, list, empty) => {
      if (!list.length) { pane.append(el('p', 'hs-note', empty)); return; }
      pane.append(paged(list.slice().reverse(), 200, (part) => table(['When', 'What', 'Where', 'Detail'], part.map(eventRow))));
    };

    const pickScene = (value, onChange) => {
      const s = el('select');
      s.setAttribute('aria-label', 'Scene');
      for (const d of docsWithText) { const o = el('option', '', sceneName(d.id)); o.value = d.id; s.append(o); }
      if (value) s.value = value;
      s.addEventListener('change', onChange);
      return s;
    };

    const changes = (pane, opts = {}) => {
      if (!docsWithText.length) { pane.append(el('p', 'hs-note', 'No text has been recorded yet.')); return; }
      let from = opts.from || 0, to = opts.to === undefined ? records.length - 1 : opts.to;
      const inRange = docsWithText.filter((d) => d.records.some((i) => i >= from && i <= to));
      const bar = el('div', 'hs-bar');
      const out = el('div', 'hs-doc');
      const scene = pickScene((inRange[0] || docsWithText[0]).id, () => draw());
      const range = el('select');
      range.setAttribute('aria-label', 'Period');
      const add = (label, a, b) => { const o = el('option', '', label); o.value = `${a}:${b}`; range.append(o); };
      add('All of history', 0, records.length - 1);
      model.sessions.slice().reverse().slice(0, 300).forEach((s) => add(`Session of ${when(s.start)}`, s.first, s.last));
      range.value = `${from}:${to}`;
      range.addEventListener('change', () => { [from, to] = range.value.split(':').map(Number); draw(); });
      const draw = () => {
        out.replaceChildren();
        const d = model.docs.get(scene.value);
        for (const s of M.tracked(records, d, from, to)) {
          const n = el(s.k === 'ins' ? 'ins' : s.k === 'del' ? 'del' : 'span', '', s.t);
          if (s.src) { n.title = SOURCE[s.src] || s.src; n.dataset.src = s.src; }
          out.append(n);
        }
      };
      bar.append(scene, range, el('span', 'hs-note', 'Added text is underlined, removed text is struck through. Pasted and imported text is shaded.'));
      pane.append(bar, out);
      draw();
    };

    const replay = (pane) => {
      if (!docsWithText.length) { pane.append(el('p', 'hs-note', 'No text has been recorded yet.')); return; }
      const bar = el('div', 'hs-bar');
      const out = el('div', 'hs-doc');
      const slider = el('input');
      slider.type = 'range'; slider.min = '0'; slider.setAttribute('aria-label', 'Position in the replay');
      const label = el('span', 'hs-note');
      const speed = el('select');
      speed.setAttribute('aria-label', 'Speed');
      for (const [v, t] of [[40, '1×'], [160, '4×'], [640, '16×'], [2560, '64×']]) { const o = el('option', '', t); o.value = v; speed.append(o); }
      speed.value = '160';
      const play = button('Play', () => (timer ? stop() : start()), 'hs-btn');
      const scene = pickScene(null, () => load());
      let timer = 0, steps = [], marks = [], at = 0;
      // Each op is a step; a mark every 200 steps keeps scrubbing quick on a long scene.
      const load = () => {
        stop();
        const d = model.docs.get(scene.value);
        steps = []; marks = [''];
        let text = '';
        for (const i of d.records) {
          const b = records[i].body;
          const ops = b.type === 'baseline' ? [[0, text, b.text]] : b.ops;
          for (const op of ops) {
            steps.push({ op, at: b.t1 || b.at, src: b.type === 'edit' ? b.src : b.type });
            text = text.slice(0, op[0]) + op[2] + text.slice(op[0] + op[1].length);
            if (steps.length % 200 === 0) marks.push(text);
          }
        }
        slider.max = String(steps.length);
        seek(steps.length);
      };
      const textAfter = (n) => {
        let text = marks[Math.floor(n / 200)];
        for (let i = n - (n % 200); i < n; i++) { const [p, gone, added] = steps[i].op; text = text.slice(0, p) + added + text.slice(p + gone.length); }
        return text;
      };
      const paint = (text, caret) => {
        const mark = el('span', 'hs-caret');
        out.replaceChildren(document.createTextNode(text.slice(0, caret)), mark, document.createTextNode(text.slice(caret)));
        if (timer) mark.scrollIntoView({ block: 'nearest' });
      };
      const seek = (n) => {
        at = n;
        slider.value = String(n);
        const s = steps[n - 1];
        paint(textAfter(n), s ? s.op[0] + s.op[2].length : 0);
        label.textContent = s ? `${when(s.at)} · ${SOURCE[s.src] || s.src} · change ${num(n)} of ${num(steps.length)}` : 'Start';
      };
      let typed = 0;
      const tick = () => {
        const s = steps[at];
        if (!s) { stop(); return; }
        const [p, gone, added] = s.op;
        // Typing appears a few characters at a time; anything else appears at once.
        const chunk = s.src === 'typed' ? Math.max(1, Math.round(Number(speed.value) / 80)) : added.length;
        typed += Math.max(1, chunk);
        if (typed >= added.length) { typed = 0; seek(at + 1); return; }
        const text = textAfter(at);
        paint(text.slice(0, p) + added.slice(0, typed) + text.slice(p + gone.length), p + typed);
      };
      const start = () => {
        if (at >= steps.length) seek(0);
        typed = 0;
        timer = setInterval(tick, Math.max(16, 12000 / Number(speed.value)));
        play.textContent = 'Pause';
      };
      const stop = () => { clearInterval(timer); timer = 0; play.textContent = 'Play'; };
      stopReplay = stop;
      speed.addEventListener('change', () => { if (timer) { stop(); start(); } });
      slider.addEventListener('input', () => { stop(); seek(Number(slider.value)); });
      bar.append(scene, play, speed, slider, label);
      pane.append(bar, out);
      load();
    };

    const integrity = (pane) => {
      const { problems } = data.integrity;
      pane.append(el('p', problems.length ? 'hs-bad' : 'hs-good', problems.length ? `${problems.length} problem(s) found.` : 'All checks passed: the chain is unbroken.'));
      if (problems.length) pane.append(table(['Record', 'Finding'], problems.slice(0, 500).map((p) => [String(p.seq), p.at ? `${p.text} (noticed ${when(p.at)})` : p.text])));
      const hash = el('code', 'hs-hash', data.head.hash);
      pane.append(el('h3', '', `Final hash (record ${num(data.head.seq)})`), hash);
      if (navigator.clipboard) pane.append(button('Copy hash', () => navigator.clipboard.writeText(data.head.hash).catch(() => {}), 'hs-btn'));
      pane.append(el('h3', '', 'What this can and cannot prove'));
      HONESTY.forEach((t) => pane.append(el('p', '', t)));
      pane.append(el('h3', '', 'Dating the final hash (done by you, outside enWriter)'));
      const ul = el('ul'); DATING.forEach((t) => ul.append(el('li', '', t))); pane.append(ul);
    };

    const TABS = {
      Overview: overview,
      Timeline: (p) => events(p, model.events, 'Nothing has been recorded yet.'),
      Sessions: sessions,
      'Pastes': (p) => events(p, model.pastes, 'Nothing was pasted or imported.'),
      Changes: changes,
      Replay: replay,
      Integrity: integrity
    };
    if (data.appendix && data.appendix.length) TABS.Notes = (p) => {
      p.append(el('p', 'hs-note', 'Current text, included by the author. It is not part of the hashed history.'));
      for (const a of data.appendix) p.append(el('h3', '', a.title), el('div', 'hs-doc', a.text));
    };

    const nav = el('div', 'hs-tabs');
    nav.setAttribute('role', 'tablist');
    const pane = el('div', 'hs-pane');
    let current = '';
    const show = (name, opts) => {
      stopReplay();
      current = name;
      pane.replaceChildren();
      for (const b of nav.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.textContent === name));
      TABS[name](pane, opts);
      pane.scrollTop = 0;
    };
    for (const name of Object.keys(TABS)) { const b = button(name, () => show(name)); b.setAttribute('role', 'tab'); nav.append(b); }
    root.replaceChildren(nav, pane);
    show('Overview');
    return { show, stop: () => stopReplay(), get tab() { return current; }, words: T.words };
  };
})();
