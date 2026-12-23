// Turns history records into what the History view and the exported report show. Pure functions.
(() => {
  'use strict';
  const T = typeof module !== 'undefined' && module.exports ? require('./text') : window.emw.historyText;
  const SESSION_GAP = 30 * 60000;
  const CHANGES = new Set(['edit', 'external', 'interrupted']);

  // records: [{ seq, hash, body }] — body is null for records left out of an export.
  function build(records) {
    const docs = new Map();   // id -> { id, title, chapter, noHistory, text, records[] }
    const chapters = new Map();
    const doc = (id) => { let d = docs.get(id); if (!d) docs.set(id, d = { id, title: '', chapter: '', noHistory: false, text: '', records: [] }); return d; };
    const events = [], series = [], sessions = [], pastes = [];
    const chars = {};   // source -> characters inserted
    let deleted = 0, total = 0, session = null, lastEnd = 0;

    const touch = (at, end) => {
      if (!session || at - session.end > SESSION_GAP) sessions.push(session = { start: at, end: at, ins: 0, del: 0, active: 0, first: 0, last: 0 });
      if (lastEnd && at - lastEnd < 120000 && at > lastEnd) session.active += at - lastEnd;
      session.active += Math.max(0, end - at);
      session.end = Math.max(session.end, end);
      lastEnd = end;
    };

    records.forEach((r, index) => {
      const b = r.body;
      if (!b) return;
      if (b.type === 'struct') {
        if (b.kind === 'chapter') { if (b.title !== undefined) chapters.set(b.id, b.title); }
        else { const d = doc(b.id); if (b.title !== undefined) d.title = b.title; if (b.chapter) d.chapter = b.chapter; }
        events.push({ index, seq: r.seq, at: b.at, type: 'struct', op: b.op, kind: b.kind, id: b.id, title: b.title, src: b.external ? 'outside' : '' });
        return;
      }
      if (b.type === 'baseline') {
        const d = doc(b.doc);
        d.noHistory = true; d.records.push(index);
        total += T.words(b.text) - T.words(d.text);
        d.text = b.text;
        series.push([b.at, total]);
        events.push({ index, seq: r.seq, at: b.at, type: 'baseline', doc: b.doc, ins: b.text.length, del: 0 });
        return;
      }
      if (!CHANGES.has(b.type)) { if (b.type === 'gap') events.push({ index, seq: r.seq, at: b.at, type: 'gap' }); return; }
      const d = doc(b.doc);
      d.records.push(index);
      const src = b.type === 'edit' ? b.src : b.type;
      let ins = 0, del = 0, insText = '', delText = '';
      const before = T.words(d.text);
      for (const [pos, gone, added] of b.ops) {
        d.text = d.text.slice(0, pos) + added + d.text.slice(pos + gone.length);
        ins += added.length; del += gone.length; insText += added; delText += gone;
      }
      total += T.words(d.text) - before;
      chars[src] = (chars[src] || 0) + ins;
      deleted += del;
      const at = b.t0 || b.at, end = b.t1 || b.at;
      touch(at, end);
      if (!session.first) session.first = index;
      session.last = index; session.ins += ins; session.del += del;
      series.push([end, total]);
      const ev = { index, seq: r.seq, at, type: 'edit', doc: b.doc, src, ins, del, insText, delText };
      events.push(ev);
      if (src === 'pasted' || src === 'imported') pastes.push(ev);
    });
    for (const d of docs.values()) d.chapterTitle = chapters.get(d.chapter) || '';
    return { docs, chapters, events, series, sessions, pastes, chars, deleted, total };
  }

  // The text of one scene just before record `index`.
  function textBefore(records, d, index) {
    let text = '';
    for (const i of d.records) {
      if (i >= index) break;
      const b = records[i].body;
      if (b.type === 'baseline') text = b.text; else for (const [p, gone, added] of b.ops) text = text.slice(0, p) + added + text.slice(p + gone.length);
    }
    return text;
  }

  // Tracked changes across records from..to (indexes, inclusive): [{ t, k: 'same'|'ins'|'del', src }].
  function tracked(records, d, from, to) {
    let segs = [{ t: textBefore(records, d, from), k: 'same' }];
    const split = (pos) => {   // index of the segment that starts at live position pos
      let seen = 0;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (s.k === 'del') continue;
        if (pos === seen) return i;
        if (pos < seen + s.t.length) {
          segs.splice(i, 1, { ...s, t: s.t.slice(0, pos - seen) }, { ...s, t: s.t.slice(pos - seen) });
          return i + 1;
        }
        seen += s.t.length;
      }
      return segs.length;
    };
    for (const i of d.records) {
      if (i < from || i > to) continue;
      const b = records[i].body;
      const ops = b.type === 'baseline' ? [[0, textBefore(records, d, i), b.text]] : b.ops;
      const src = b.type === 'edit' ? b.src : b.type;
      for (const [pos, gone, added] of ops) {
        let at = split(pos);
        if (gone.length) {
          const stop = split(pos + gone.length);
          at = split(pos);
          for (let j = at; j < stop; j++) if (segs[j].k !== 'del') segs[j] = { ...segs[j], k: 'del' };
          at = stop;
        }
        if (added) segs.splice(at, 0, { t: added, k: 'ins', src });
      }
    }
    segs = segs.filter((s) => s.t);
    return segs.reduce((out, s) => {
      const last = out[out.length - 1];
      if (last && last.k === s.k && last.src === s.src) last.t += s.t; else out.push({ ...s });
      return out;
    }, []);
  }

  const api = { build, textBefore, tracked };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.emw.historyModel = api;
})();
