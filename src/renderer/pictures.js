// Pictures in notes (and in character, place and tag pages): names, "show as name", and the popup.
// A picture's name lives on the <img> as data-name, so it travels with the text. Hiding is only CSS:
// the image in the document, and so in the saved file, is never touched.
(() => {
  'use strict';
  const MAX = 120;
  const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX);
  // Clipboard pictures arrive as "image.png", which says nothing.
  const fileName = (s) => { const n = cleanName(s); return /^image\.\w+$/i.test(n) ? '' : n; };
  function nextName(used) {
    let i = 1;
    while (used.has(`Picture ${i}`)) i++;
    return `Picture ${i}`;
  }
  if (typeof module === 'object' && module.exports) { module.exports = { cleanName, fileName, nextName }; return; }

  const emw = window.emw;
  const st = emw.settings;
  const root = document.documentElement;
  const hidden = () => !!(st && st.get('hideNotePictures'));
  const nameOf = (img) => img.getAttribute('data-name') || 'Picture';

  // ---- names ------------------------------------------------------------------------------------
  // Gives every unnamed picture in `host` a default. Nothing is saved until the text is next edited.
  function prepare(host) {
    const imgs = [...host.querySelectorAll('img')];
    const used = new Set(imgs.map((i) => i.getAttribute('data-name')).filter(Boolean));
    for (const img of imgs) {
      if (!img.getAttribute('data-name')) { const n = nextName(used); used.add(n); img.setAttribute('data-name', n); }
    }
    for (const img of imgs) chipRule(img.getAttribute('data-name'));
  }

  // ---- the name shown in place of a picture -------------------------------------------------------
  const sheet = document.head.appendChild(document.createElement('style')).sheet;
  const made = new Set();
  const measure = document.createElement('canvas').getContext('2d');
  const xml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function chipRule(name) {
    if (made.has(name)) return;
    made.add(name);
    const css = getComputedStyle(root);
    const token = (n, d) => css.getPropertyValue(n).trim() || d;
    const font = '13px system-ui, sans-serif';
    measure.font = font;
    let text = name;
    while (text.length > 4 && measure.measureText(text).width > 300) text = text.slice(0, -2).trimEnd() + '…';
    const w = Math.ceil(measure.measureText(text).width) + 42;
    const ink = token('--ink', '#888'), edge = token('--accent-edge', '#888');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="28">`
      + `<rect x=".5" y=".5" width="${w - 1}" height="27" rx="6" fill="none" stroke="${xml(edge)}"/>`
      + `<g fill="none" stroke="${xml(ink)}" stroke-width="1.3"><rect x="10" y="8" width="14" height="12" rx="2"/><path d="M11 18l4-4 3 3 2-2 3 3"/></g>`
      + `<text x="31" y="18.5" font-family="system-ui, sans-serif" font-size="13" fill="${xml(ink)}">${xml(text)}</text></svg>`;
    const sel = `html.hide-pictures :is(.mini-area, .dl-body) img[data-name="${name.replace(/["\\]/g, '\\$&')}"]`;
    try { sheet.insertRule(`${sel} { content: url("data:image/svg+xml,${encodeURIComponent(svg)}"); }`, sheet.cssRules.length); } catch { /* the plain picture shows */ }
  }
  function repaint() {
    const names = [...made];
    made.clear();
    while (sheet.cssRules.length) sheet.deleteRule(0);
    names.forEach(chipRule);
  }

  // ---- the popup ----------------------------------------------------------------------------------
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  // `rename(name)` is left out where the text cannot be changed. `back()` returns the focus.
  function open(img, { rename, back } = {}) {
    if (document.querySelector('dialog[open]')) return;
    const dlg = el('dialog', 'pic-dialog');
    dlg.setAttribute('aria-label', nameOf(img));
    const box = el('div', 'pic-box');
    const big = el('img', 'pic-big');
    big.src = img.getAttribute('src');
    big.alt = nameOf(img);
    const row = el('div', 'pic-row');
    const input = el('input');
    input.value = nameOf(img);
    input.maxLength = MAX;
    input.spellcheck = false;
    input.readOnly = !rename;
    input.setAttribute('aria-label', 'Picture name');
    const close = el('button', 'quiet', 'Close');
    close.type = 'button';
    row.append(input, close);
    box.append(big, row);
    dlg.append(box);
    let cancelled = false;
    close.addEventListener('click', () => dlg.close());
    dlg.addEventListener('cancel', () => { cancelled = input.value !== nameOf(img) && document.activeElement === input; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); dlg.close(); } });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });   // outside the box
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (back) back();
      const next = cleanName(input.value);
      if (rename && !cancelled && next && next !== nameOf(img)) rename(next);
    });
    document.body.append(dlg);
    dlg.showModal();
    close.focus();
  }

  const apply = () => root.classList.toggle('hide-pictures', hidden());
  if (st) st.onChange((key) => { if (key === 'hideNotePictures') apply(); });
  root.addEventListener('emw:themechange', repaint);
  apply();

  emw.pictures = { cleanName, fileName, nextName, prepare, open, nameOf, hidden };
})();
