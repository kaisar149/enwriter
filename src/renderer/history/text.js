// Plain text of a scene and the differences between two versions of it. The editor, the main
// process and the exported report all use this one file, so they always agree. No DOM needed.
(() => {
  'use strict';
  const BLOCK = /^(p|div|h[1-6]|li|ul|ol|blockquote|pre|tr|table|hr)$/;
  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  const decode = (s) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n <= 0x10ffff ? String.fromCodePoint(n) : m; }
    return Object.prototype.hasOwnProperty.call(NAMED, e.toLowerCase()) ? NAMED[e.toLowerCase()] : m;
  });

  // Text and paragraph breaks only: one line per paragraph.
  function textOfHtml(html) {
    const lines = [];
    let cur = '', has = false, br = false;
    const end = () => { if (has) lines.push(cur); cur = ''; has = false; br = false; };
    const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?:"[^"]*"|'[^']*'|[^'">])*>|([^<]+|<)/g;
    for (let m; (m = re.exec(String(html || '')));) {
      if (m[3] !== undefined) {
        const t = decode(m[3]).replace(/[\r\n]+/g, ' ').replace(/\u00a0/g, ' ');
        if (!t) continue;
        if (br) { lines.push(cur); cur = ''; br = false; }
        cur += t; has = true;
      } else if (m[2]) {
        const tag = m[2].toLowerCase();
        if (tag === 'br') { if (br) { lines.push(cur); cur = ''; } br = true; has = true; }   // a last <br> only holds a line open
        else if (BLOCK.test(tag)) end();
      }
    }
    end();
    return lines.join('\n');
  }

  const high = (c) => c >= 0xd800 && c <= 0xdbff;
  // One [pos, deleted, inserted] between two strings, or null. Never splits a surrogate pair.
  function span(a, b) {
    if (a === b) return null;
    const max = Math.min(a.length, b.length);
    let p = 0;
    while (p < max && a[p] === b[p]) p++;
    if (p && high(a.charCodeAt(p - 1))) p--;
    let s = 0;
    while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    if (s && high(a.charCodeAt(a.length - s - 1))) s--;
    return [p, a.slice(p, a.length - s), b.slice(p, b.length - s)];
  }

  // A list of ops, applied in order, turning a into b. Changes in separate paragraphs stay separate.
  function diff(a, b) {
    const one = span(a, b);
    if (!one) return [];
    const A = a.split(/(?<=\n)/), B = b.split(/(?<=\n)/);
    let p = 0, s = 0;
    while (p < A.length && p < B.length && A[p] === B[p]) p++;
    while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
    const x = A.slice(p, A.length - s), y = B.slice(p, B.length - s);
    const n = x.length, m = y.length;
    if (n < 2 || m < 2 || n * m > 4e6) return [one];
    // Longest common run of whole lines, then one span for each gap.
    const L = new Uint32Array((n + 1) * (m + 1)), at = (i, j) => i * (m + 1) + j;
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[at(i, j)] = x[i] === y[j] ? L[at(i + 1, j + 1)] + 1 : Math.max(L[at(i + 1, j)], L[at(i, j + 1)]);
    const ops = [];
    let pos = A.slice(0, p).join('').length, i = 0, j = 0, del = '', ins = '';
    const flush = () => {
      const op = span(del, ins);
      if (op) ops.push([pos + op[0], op[1], op[2]]);
      pos += ins.length; del = ''; ins = '';
    };
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) { flush(); pos += x[i].length; i++; j++; }
      else if (j >= m || (i < n && L[at(i + 1, j)] >= L[at(i, j + 1)])) del += x[i++];
      else ins += y[j++];
    }
    flush();
    return ops;
  }

  // The text after the ops, or null if one of them does not fit.
  function apply(text, ops) {
    for (const [pos, del, ins] of ops) {
      if (pos > text.length || text.slice(pos, pos + del.length) !== del) return null;
      text = text.slice(0, pos) + ins + text.slice(pos + del.length);
    }
    return text;
  }

  const words = (t) => (t.match(/\S+/g) || []).length;
  const api = { textOfHtml, diff, apply, words };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { window.emw = window.emw || {}; window.emw.historyText = api; }
})();
