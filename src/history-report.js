'use strict';
// Builds the self-contained HTML report (main process only).
const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { sha, ZERO } = require('./history');

const R = path.join(__dirname, 'renderer', 'history');

// Which records may show their contents when only `chapterIds` are exported.
function select(records, chapterIds) {
  const chapters = new Set(chapterIds), scenes = new Set();
  for (const r of records) {
    const b = r.body;
    if (!b) continue;
    if (b.type === 'struct' && b.kind === 'scene' && chapters.has(b.chapter)) scenes.add(b.id);
  }
  return records.map((r) => {
    const b = r.body;
    const show = b && (b.type === 'genesis' || b.type === 'session' || b.type === 'gap' ||
      (b.type === 'struct' && (b.kind === 'chapter' ? chapters.has(b.id) : scenes.has(b.id))) ||
      (b.doc && scenes.has(b.doc)));
    return show ? { seq: r.seq, salt: r.salt, raw: r.raw } : { seq: r.seq, b: sha(r.salt + r.raw) };
  });
}

// Runs inside the report: its own SHA-256, so it works from a file without any permissions.
function reportMain() {
  'use strict';
  const K = [], H0 = [];
  for (let n = 2; K.length < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (H0.length < 8) H0.push((Math.sqrt(n) % 1) * 4294967296 | 0);
    K.push((Math.cbrt(n) % 1) * 4294967296 | 0);
  }
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  function sha256(str) {
    const bytes = new TextEncoder().encode(str);
    const buf = new Uint8Array(((bytes.length + 72) >> 6) << 6);
    buf.set(bytes); buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(buf.length - 8, Math.floor(bytes.length / 0x20000000));
    view.setUint32(buf.length - 4, (bytes.length << 3) >>> 0);
    const h = H0.slice(), w = new Int32Array(64);
    for (let o = 0; o < buf.length; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getInt32(o + i * 4);
      for (let i = 16; i < 64; i++) w[i] = (w[i - 16] + (rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 7] + (rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10))) | 0;
      let [a, b, c, d, e, f, g, j] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (j + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        j = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a, b, c, d, e, f, g, j].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
    }
    return h.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
  }

  const data = JSON.parse(document.getElementById('data').textContent);
  const problems = [];
  let prev = data.zero, seq = 0;
  const records = data.records.map((r) => {
    if (r.seq !== seq + 1) problems.push({ seq: r.seq, text: 'Records are missing from this report.' });
    const hash = sha256(prev + '|' + r.seq + '|' + (r.raw === undefined ? r.b : sha256(r.salt + r.raw)));
    prev = hash; seq = r.seq;
    return { seq: r.seq, hash, body: r.raw === undefined ? null : JSON.parse(r.raw) };
  });
  if (prev !== data.head.hash) problems.push({ seq, text: 'The records in this file do not add up to the stated final hash: the file was altered, or the log was already damaged.' });
  for (const p of data.problems) problems.push({ seq: p.seq, at: p.at, text: p.text + ' (found by enWriter at export)' });
  window.emw.historyPanel(document.getElementById('app'), { records, integrity: { problems }, head: data.head, appendix: data.appendix });
}

async function buildReport({ title, records, head, problems, chapterIds, appendix = [] }) {
  const tokens = `:root{--page:#fbf9f5;--ink:#222;--muted:#666;--line:#ddd;--pressed:#e8e4dc;--surface-card:#fff;--border-soft:#e2ded6;--border-strong:#c9c4ba;--accent:#b08455;--accent-edge:#96673a;--status-done:#2c7a4f;--status-draft:#d9a43a;--danger-ink:#a93a30;--serif:Georgia,serif;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--page:#222;--ink:#dcdcdc;--muted:#999;--line:#333;--pressed:#3b3b3b;--surface-card:#272727;--border-soft:#333;--border-strong:#444;--accent:#e8caa4;--accent-edge:#e8caa4;--status-done:#6fbf8f;--status-draft:#d9b36a;--danger-ink:#e58b80;color-scheme:dark}}
html,body{margin:0;background:var(--page);color:var(--ink);font:14px/1.5 system-ui,sans-serif}
header{padding:14px 24px 0}h1{margin:0;font:600 22px var(--serif)}button{border:0;border-radius:4px}button,select{font:inherit;color:inherit;background:none;cursor:pointer}option{color:#222}
#app{display:flex;flex-direction:column}.hs-doc{max-height:70vh;overflow:auto}`;
  // LF only: the browser normalises line ends, and the CSP hash must match what it sees.
  const read = async (n) => (await fs.readFile(path.join(R, n), 'utf8')).replace(/\r\n?/g, '\n');
  const script = [await read('text.js'), await read('model.js'), await read('panel.js'), `(${reportMain.toString().replace(/\r\n?/g, '\n')})();`].join('\n').replace(/<\/script/gi, '<\\/script');
  const css = tokens + (await read('panel.css'));
  const data = JSON.stringify({ zero: ZERO, head, problems, records: select(records, chapterIds), appendix }).replace(/</g, '\\u003c');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hash = createHash('sha256').update(script).digest('base64');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Writing history: ${esc(title)}</title>
<style>${css}</style></head>
<body><header><h1>Writing history: ${esc(title)}</h1><p>Exported ${esc(new Date().toISOString())} by enWriter. Contains deleted text.</p></header>
<div id="app"><p style="padding:24px">Checking the record… (this needs JavaScript)</p></div>
<script type="application/json" id="data">${data}</script>
<script>${script}</script></body></html>`;
}

module.exports = { buildReport, select };
