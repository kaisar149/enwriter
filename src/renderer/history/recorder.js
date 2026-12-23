// Watches the editor and groups what happens into short bursts, each marked with where the text came from.
// The bursts travel to the main process with the save; it checks them against the text itself.
(() => {
  'use strict';
  const emw = window.emw;
  const T = emw.historyText;
  const PAUSE = 2000, LONGEST = 30000;
  const editorEl = document.getElementById('editor');
  const session = Math.random().toString(36).slice(2, 8);
  let n = 0;
  let prev = '';
  let forced = null;      // set while the app itself changes the text
  let pasting = null;
  let internalDrag = false;
  const cuts = [];        // text recently cut, to tell a move from a paste
  const pending = new Map();   // scene id -> bursts not yet saved

  const plain = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function sourceOf(type) {
    if (forced) return forced;
    if (pasting) return pasting;
    if (type === 'historyUndo') return 'undo';
    if (type === 'historyRedo') return 'redo';
    if (type === 'insertFromDrop') return internalDrag ? 'moved' : 'imported';
    if (type === 'deleteByDrag') return 'moved';
    if (type === 'insertFromPaste') return 'pasted';
    return 'typed';
  }

  // Joins an op onto the one before when it simply continues it (typing on, or backspacing).
  function join(burst, op) {
    const last = burst.ops[burst.ops.length - 1];
    if (!last) return false;
    const [p, del, ins] = op;
    if (!del && p === last[0] + last[2].length) { last[2] += ins; return true; }
    if (!ins && !last[2] && p + del.length === last[0]) { last[0] = p; last[1] = del + last[1]; return true; }
    if (!ins && !last[2] && p === last[0]) { last[1] += del; return true; }
    return false;
  }
  const near = (burst, op) => {
    const last = burst.ops[burst.ops.length - 1];
    return Math.abs(op[0] - (last[0] + last[2].length)) <= 80;
  };

  function record(type) {
    const d = emw.curDoc && emw.curDoc();
    const text = T.textOfHtml(editorEl.innerHTML);
    const ops = T.diff(prev, text);
    prev = text;
    if (!ops.length || !d || d.kind !== 'scene') return;
    const src = sourceOf(type);
    const now = Date.now();
    const list = pending.get(d.item.id) || [];
    pending.set(d.item.id, list);
    for (const op of ops) {
      let b = list[list.length - 1];
      if (!b || b.sealed || b.src !== src || src === 'pasted' || src === 'imported' || now - b.t1 > PAUSE || now - b.t0 > LONGEST || !near(b, op)) {
        list.push(b = { id: `${session}-${++n}`, t0: now, t1: now, src, ops: [] });
      }
      b.t1 = now;
      if (!join(b, op)) b.ops.push(op);
    }
  }

  editorEl.addEventListener('input', (e) => record(e.inputType));
  editorEl.addEventListener('paste', (e) => {
    const t = plain(e.clipboardData.getData('text/plain'));
    pasting = t && cuts.includes(t) ? 'moved' : 'pasted';
    setTimeout(() => { pasting = null; }, 0);
  }, true);
  editorEl.addEventListener('cut', () => {
    const t = plain(getSelection().toString());
    if (t) { cuts.push(t); if (cuts.length > 30) cuts.shift(); }
  }, true);
  editorEl.addEventListener('dragstart', () => { internalDrag = true; });
  document.addEventListener('dragend', () => setTimeout(() => { internalDrag = false; }, 0));

  emw.history = {
    // The editor was filled by the app: that is not writing.
    loaded() { prev = T.textOfHtml(editorEl.innerHTML); },
    // Run a synchronous editor change that has a known source.
    mark(src, fn) { forced = src; try { return fn(); } finally { forced = null; } },
    // The unsaved bursts of one scene. They are sealed, so later typing starts a new one.
    take(id) { const list = pending.get(id) || []; list.forEach((b) => { b.sealed = true; }); return list.map((b) => ({ id: b.id, t0: b.t0, t1: b.t1, src: b.src, ops: b.ops })); },
    saved(id, sent) {
      const done = new Set(sent.map((b) => b.id));
      const left = (pending.get(id) || []).filter((b) => !done.has(b.id));
      if (left.length) pending.set(id, left); else pending.delete(id);
    },
    clear() { pending.clear(); cuts.length = 0; prev = ''; }
  };
})();
