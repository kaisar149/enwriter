'use strict';
// Writing history (main process only).
//
//   <book>.mwt/History/000000000001.jsonl      current segment, one record per line, append-only
//   <book>.mwt/History/000000000001.jsonl.gz   closed segments (named by their first seq)
//   <book>.mwt/History/head.json               { seq, hash } of the newest record
//   <book>.mwt/History/state.json              a cache of the replayed text, safe to delete
//
// Record: {"seq","prev","hash","salt","body"} where body is a JSON string and
//   bodyHash = sha256(salt + body), hash = sha256(prev + "|" + seq + "|" + bodyHash)
// It sits outside Files/, so restoring a snapshot never rewinds it.

const path = require('node:path');
const fs = require('node:fs/promises');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { createHash, randomBytes } = require('node:crypto');
const T = require('./renderer/history/text');
const { checked } = require('./book-paths');
const { writeAtomic, inspectJson } = require('./files');

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
const ZERO = '0'.repeat(64);
const SEGMENT_BYTES = 1024 * 1024;
const CACHE_EVERY = 200;
const SEGMENT_RE = /^(\d{12})\.jsonl(\.gz)?$/;
const SOURCES = new Set(['typed', 'pasted', 'imported', 'moved', 'replace', 'restore', 'undo', 'redo', 'copied', 'unattributed']);
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const hashOf = (prev, seq, bodyHash) => sha(`${prev}|${seq}|${bodyHash}`);
const str = (v) => (typeof v === 'string' ? v.slice(0, 300) : '');

// What the renderer says happened. Anything odd is dropped; the text comparison covers the gap.
function cleanBursts(list, now = Date.now()) {
  if (!Array.isArray(list) || list.length > 5000) return [];
  const out = [];
  let size = 0;
  for (const b of list) {
    if (!b || typeof b.id !== 'string' || b.id.length > 60 || !SOURCES.has(b.src) || !Array.isArray(b.ops) || b.ops.length > 5000) continue;
    const ok = b.ops.every((o) => Array.isArray(o) && o.length === 3 && Number.isInteger(o[0]) && o[0] >= 0 && typeof o[1] === 'string' && typeof o[2] === 'string');
    if (!ok) continue;
    for (const o of b.ops) size += o[1].length + o[2].length;
    if (size > 20e6) break;
    const t1 = Number.isFinite(b.t1) ? Math.min(b.t1, now) : now;
    const t0 = Number.isFinite(b.t0) ? Math.min(b.t0, t1) : t1;
    out.push({ id: b.id, t0, t1, src: b.src, ops: b.ops.map((o) => [o[0], o[1], o[2]]) });
  }
  return out;
}

// { chapters: [{ id, title, scenes: [{ id, title }] }] }
function shape(index) {
  const arr = (v) => (Array.isArray(v) ? v : []);
  const id = (v) => typeof v === 'string' && /^[\w-]+$/.test(v);
  return arr(index && index.chapters).filter((c) => c && id(c.id)).map((c) => ({
    id: c.id, title: str(c.title), scenes: arr(c.scenes).filter((s) => s && id(s.id)).map((s) => ({ id: s.id, title: str(s.title) }))
  }));
}

// Ids whose order changed: everything outside the longest increasing run of old positions.
function moved(before, after) {
  const pos = new Map(before.map((id, i) => [id, i]));
  const seq = after.filter((id) => pos.has(id));
  const tails = [], prev = new Array(seq.length), ends = [];
  seq.forEach((id, i) => {
    const v = pos.get(id);
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < v) lo = mid + 1; else hi = mid; }
    tails[lo] = v; prev[i] = lo ? ends[lo - 1] : -1; ends[lo] = i;
  });
  const stay = new Set();
  for (let i = tails.length ? ends[tails.length - 1] : -1; i >= 0; i = prev[i]) stay.add(seq[i]);
  return seq.filter((id) => !stay.has(id));
}

function structChanges(before, after, seen) {
  const flat = (list) => {
    const ch = new Map(), sc = new Map();
    for (const c of list) { ch.set(c.id, c); for (const s of c.scenes) sc.set(s.id, { ...s, chapter: c.id }); }
    return { ch, sc };
  };
  const a = flat(before), b = flat(after), out = [];
  const movedCh = new Set(moved(before.map((c) => c.id), after.map((c) => c.id)));
  const movedSc = new Set();
  for (const c of after) {
    const old = a.ch.get(c.id);
    if (old) moved(old.scenes.map((s) => s.id), c.scenes.map((s) => s.id)).forEach((id) => movedSc.add(id));
  }
  for (const [kind, was, now, movedIds] of [['chapter', a.ch, b.ch, movedCh], ['scene', a.sc, b.sc, movedSc]]) {
    for (const [id, x] of now) {
      const y = was.get(id);
      const base = { kind, id, title: x.title, ...(x.chapter ? { chapter: x.chapter } : {}) };
      if (!y) out.push({ op: seen.has(id) ? 'restore' : 'create', ...base });
      else {
        if (y.title !== x.title) out.push({ op: 'rename', ...base, from: y.title });
        if (movedIds.has(id) || y.chapter !== x.chapter) out.push({ op: 'move', ...base });
      }
    }
    for (const [id, y] of was) if (!now.has(id)) out.push({ op: 'delete', kind, id, title: y.title, ...(y.chapter ? { chapter: y.chapter } : {}) });
  }
  return out;
}

async function segments(dir) {
  await checked(path.dirname(dir), 'History');
  let names = [];
  try { names = await fs.readdir(dir); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const byFirst = new Map();
  for (const n of names) {
    const m = SEGMENT_RE.exec(n);
    if (m && (!byFirst.has(m[1]) || m[2])) byFirst.set(m[1], n);   // a compressed copy wins over a leftover plain one
  }
  return [...byFirst].sort().map(([first, name]) => ({ first: Number(first), name, gz: name.endsWith('.gz') }));
}
async function segmentText(dir, s) {
  const buf = await fs.readFile(await checked(path.dirname(dir), 'History', s.name));
  return (s.gz ? await gunzip(buf) : buf).toString('utf8');
}
const parseLine = (line) => {
  try {
    const r = JSON.parse(line);
    return r && Number.isInteger(r.seq) && typeof r.hash === 'string' && typeof r.body === 'string' ? r : null;
  } catch { return null; }
};

// Every record with the problems found on the way. Reads only; changes nothing.
async function readAll(bookDir) {
  const dir = path.join(bookDir, 'History');
  const records = [], problems = [];
  let prev = ZERO, seq = 0;
  const texts = new Map();
  for (const s of await segments(dir)) {
    let text;
    try { text = await segmentText(dir, s); } catch { problems.push({ seq: s.first, text: `${s.name} cannot be read.` }); continue; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      const r = parseLine(line);
      if (!r) { problems.push({ seq: seq + 1, text: 'A record is damaged.' }); continue; }
      if (r.seq !== seq + 1) problems.push({ seq: r.seq, text: `Records are missing or out of order (expected ${seq + 1}).` });
      else if (r.prev !== prev) problems.push({ seq: r.seq, text: 'The chain is broken: an earlier record was changed.' });
      if (hashOf(r.prev, r.seq, sha(r.salt + r.body)) !== r.hash) problems.push({ seq: r.seq, text: 'This record was changed after it was written.' });
      seq = r.seq; prev = r.hash;
      let body = null;
      try { body = JSON.parse(r.body); } catch { problems.push({ seq: r.seq, text: 'A record is damaged.' }); }
      if (body) {
        if (body.type === 'baseline') texts.set(body.doc, body.text);
        else if (body.ops) {
          const next = T.apply(texts.get(body.doc) || '', body.ops);
          if (next === null) problems.push({ seq: r.seq, text: 'This change does not fit the text before it.' });
          else texts.set(body.doc, next);
          if (body.type === 'external') problems.push({ seq: r.seq, at: body.at, text: 'Text was changed outside enWriter.', outside: true });
        } else if (body.type === 'gap') problems.push({ seq: r.seq, at: body.at, text: `Records ${r.seq} to ${body.expected} had been removed from the end of the log.` });
      }
      records.push({ seq: r.seq, prev: r.prev, hash: r.hash, salt: r.salt, raw: r.body, body });
    }
  }
  const head = (await inspectJson(await checked(bookDir, 'History', 'head.json'))).data;
  if (records.length && (!head || head.seq !== seq || head.hash !== prev)) problems.push({ seq, text: 'The end of the log does not match its head record.' });
  return { records, problems, head: { seq, hash: prev }, texts };
}

function open(bookDir) {
  const dir = path.join(bookDir, 'History');
  const file = (n) => checked(bookDir, 'History', n);
  let st = null;           // { seq, hash, docs: Map(id -> { t, p }), struct, seen: Set }
  let segment = null;      // { name, bytes } of the plain segment being appended to
  let cachedSeq = 0;
  let sessionOpen = false;
  let chain = Promise.resolve();
  const pending = new Map();   // scene not in the index yet -> { bursts, src }
  const applied = new Set();   // burst ids already logged, so a retried save is not counted twice
  const serial = (fn) => { const run = chain.catch(() => {}).then(fn); chain = run.catch(() => {}); return run; };

  const readFileText = async (id) => {
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) return null;
    try { return T.textOfHtml(await fs.readFile(await checked(bookDir, 'Files', id + '.html'), 'utf8')); } catch (err) { return err.code === 'ENOENT' ? '' : null; }
  };

  function reduce(body) {
    if (body.type === 'baseline') st.docs.set(body.doc, { t: body.text, p: null });
    else if (body.ops) {
      const d = st.docs.get(body.doc) || { t: '', p: null };
      const next = T.apply(d.t, body.ops);
      if (next !== null) st.docs.set(body.doc, { t: next, p: d.t });
    } else if (body.type === 'layout') st.struct = body.after;
    if (body.type === 'struct' || body.type === 'genesis') st.seen.add(body.id);
  }

  async function append(bodies) {
    if (!bodies.length) return;
    await fs.mkdir(await checked(bookDir, 'History'), { recursive: true });
    const at = Date.now();
    let { seq, hash } = st;
    const made = [];
    const lines = bodies.map((b) => {
      const body = JSON.stringify({ at, ...b });
      const salt = randomBytes(16).toString('hex');
      const prev = hash;
      seq++; hash = hashOf(prev, seq, sha(salt + body));
      made.push(b);
      return JSON.stringify({ seq, prev, hash, salt, body }) + '\n';
    }).join('');
    if (!segment) segment = { name: String(st.seq + 1).padStart(12, '0') + '.jsonl', bytes: 0 };
    const flags = require('node:fs').constants;
    const h = await fs.open(await file(segment.name), flags.O_APPEND | flags.O_CREAT | flags.O_WRONLY | (flags.O_NOFOLLOW || 0));
    try { await h.writeFile(lines, 'utf8'); await h.sync(); } finally { await h.close(); }
    made.forEach(reduce);
    st.seq = seq; st.hash = hash;
    segment.bytes += Buffer.byteLength(lines);
    await writeAtomic(await file('head.json'), JSON.stringify({ seq, hash }));
    if (segment.bytes >= SEGMENT_BYTES) {
      await writeAtomic(await file(segment.name + '.gz'), await gzip(await fs.readFile(await file(segment.name))));
      await fs.rm(await file(segment.name), { force: true });
      segment = null;
    }
    if (st.seq - cachedSeq >= CACHE_EVERY) await saveCache();
  }

  async function saveCache() {
    if (!st || st.seq === cachedSeq) return;
    await writeAtomic(await file('state.json'), JSON.stringify({ seq: st.seq, hash: st.hash, docs: [...st.docs], struct: st.struct, seen: [...st.seen] }));
    cachedSeq = st.seq;
  }

  const session = () => (sessionOpen ? [] : (sessionOpen = true, [{ type: 'session', op: 'start' }]));

  // Brings the in-memory state up to the end of the log, without changing any record.
  async function load() {
    if (st) return;
    const list = await segments(dir);
    const cache = (await inspectJson(await file('state.json'))).data;
    const fresh = () => ({ seq: 0, hash: ZERO, docs: new Map(), struct: [], seen: new Set() });
    const replay = async (from) => {
      st = from ? { seq: from.seq, hash: from.hash, docs: new Map(from.docs), struct: from.struct, seen: new Set(from.seen) } : fresh();
      let linked = !from;
      for (let i = 0; i < list.length; i++) {
        if (from && list[i + 1] && list[i + 1].first <= from.seq) continue;
        for (const line of (await segmentText(dir, list[i])).split('\n')) {
          const r = line && parseLine(line);
          if (!r) continue;
          if (from && r.seq <= from.seq) { if (r.seq === from.seq) linked = r.hash === from.hash; continue; }
          try { reduce(JSON.parse(r.body)); } catch { /* verify reports it */ }
          st.seq = r.seq; st.hash = r.hash;
        }
      }
      return linked;
    };
    const usable = cache && Number.isInteger(cache.seq) && Array.isArray(cache.docs) && Array.isArray(cache.seen);
    if (!usable || !(await replay(cache))) await replay(null);
    cachedSeq = st.seq;
    const last = list[list.length - 1];
    if (last && !last.gz) {
      const text = await segmentText(dir, last);
      // A half-written last line (power cut) was never acknowledged; end it so new lines stay whole.
      if (text && !text.endsWith('\n')) await fs.appendFile(await file(last.name), '\n');
      segment = { name: last.name, bytes: Buffer.byteLength(text) };
    }
    const head = (await inspectJson(await file('head.json'))).data;
    if (head && head.seq > st.seq) await append([{ type: 'gap', expected: head.seq, expectedHash: str(head.hash) }]);
  }

  // Scene files that differ from the log. src null means "nobody in the app did this".
  async function compare(src) {
    const out = [];
    for (const c of st.struct) for (const s of c.scenes) {
      const disk = await readFileText(s.id);
      if (disk === null) continue;
      const d = st.docs.get(s.id);
      if (disk === (d ? d.t : '')) continue;
      const ops = T.diff(d ? d.t : '', disk);
      if (src) out.push({ type: 'edit', doc: s.id, src, t0: Date.now(), t1: Date.now(), ops });
      else if (d && d.p === disk) out.push({ type: 'interrupted', doc: s.id, ops });
      else out.push({ type: 'external', doc: s.id, ops });
    }
    return out;
  }

  async function structure(index, { external = false, src = null } = {}) {
    const after = shape(index);
    if (JSON.stringify(after) === JSON.stringify(st.struct)) return;
    const changes = structChanges(st.struct, after, st.seen);
    const had = new Set(st.struct.flatMap((c) => c.scenes.map((s) => s.id)));
    const bodies = changes.map((c) => ({ type: 'struct', ...c, ...(external ? { external: true } : {}) }));
    // The whole outline goes in a record of its own, so an export can leave it out.
    await append([...(external ? [] : session()), ...bodies, { type: 'layout', after }]);
    // Scenes that just appeared may already have text (duplicated, migrated, restored).
    const texts = [];
    for (const s of after.flatMap((c) => c.scenes)) {
      if (had.has(s.id)) continue;
      const hint = pending.get(s.id);
      pending.delete(s.id);
      const disk = await readFileText(s.id);
      const known = (st.docs.get(s.id) || { t: '' }).t;
      if (disk === null || disk === known) continue;
      const how = (hint && hint.src) || src;
      if (how === 'baseline') texts.push({ type: 'baseline', doc: s.id, text: disk });
      else if (external && !how) texts.push({ type: 'external', doc: s.id, ops: T.diff(known, disk) });
      else texts.push({ type: 'edit', doc: s.id, src: SOURCES.has(how) ? how : 'unattributed', t0: Date.now(), t1: Date.now(), ops: T.diff(known, disk) });
    }
    await append(texts);
  }

  return {
    // Called when the book is opened.
    start: (index, title) => serial(async () => {
      await load();
      if (!st.seq) {
        const struct = shape(index);
        const bodies = [{ type: 'genesis', title: str(title) }];
        for (const c of struct) {
          bodies.push({ type: 'struct', op: 'existing', kind: 'chapter', id: c.id, title: c.title });
          for (const s of c.scenes) bodies.push({ type: 'struct', op: 'existing', kind: 'scene', id: s.id, title: s.title, chapter: c.id });
        }
        bodies.push({ type: 'layout', after: struct });
        for (const c of struct) for (const s of c.scenes) {
          const text = await readFileText(s.id);
          if (text) bodies.push({ type: 'baseline', doc: s.id, text });
        }
        await append(bodies);
        return;
      }
      await structure(index, { external: true });
      await append(await compare(null));
    }),
    // Before a scene file is written.
    write: (id, html, bursts, src) => serial(async () => {
      await load();
      const scene = st.struct.some((c) => c.scenes.some((s) => s.id === id));
      if (!scene) { if (src || (bursts && bursts.length)) pending.set(id, { src: src || (bursts[0] && bursts[0].src) }); return; }
      const text = T.textOfHtml(html);
      let cur = (st.docs.get(id) || { t: '' }).t;
      const bodies = [];
      if (src === 'baseline' && !cur && text) { await append([{ type: 'baseline', doc: id, text }]); return; }
      const used = [];
      for (const b of cleanBursts(bursts)) {
        if (applied.has(b.id)) continue;
        const next = T.apply(cur, b.ops);
        if (next === null) break;
        bodies.push({ type: 'edit', doc: id, src: b.src, t0: b.t0, t1: b.t1, ops: b.ops });
        used.push(b.id);
        cur = next;
      }
      if (cur !== text) bodies.push({ type: 'edit', doc: id, src: SOURCES.has(src) ? src : 'unattributed', t0: Date.now(), t1: Date.now(), ops: T.diff(cur, text) });
      if (bodies.length) await append([...session(), ...bodies]);
      used.forEach((x) => applied.add(x));
    }),
    index: (index) => serial(async () => { await load(); await structure(index); }),
    // After the app itself replaced files (snapshot restore, recovery).
    sync: (index, src) => serial(async () => { await load(); if (!st.seq) return; await structure(index, { src }); await append(await compare(src)); }),
    close: () => serial(async () => {
      if (!st) return;
      if (sessionOpen) { sessionOpen = false; await append([{ type: 'session', op: 'end' }]); }
      await saveCache();
    }),
    read: () => serial(() => readAll(bookDir))
  };
}

module.exports = { open, readAll, cleanBursts, sha, hashOf, ZERO };
