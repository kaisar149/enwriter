// The Graph tab: draws the model on a canvas and handles pan, zoom, drag, search, filters and the
// local graph. Read-only: nothing here changes the book, so there is nothing to undo. Positions and
// zoom last for the session; the filters are remembered per book.
(() => {
  'use strict';
  const emw = window.emw;
  const S = emw.store;
  const M = emw.graphModel;
  const N = emw.names;
  const root = document.getElementById('view-graph');
  const Z_MIN = 0.05, Z_MAX = 3, SLICE_MS = 9;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (cls, label, text) => { const b = el('button', cls, text); b.type = 'button'; if (label) b.title = label; return b; };
  const dot = (type, color) => {
    const d = el('span', 'gv-dot');
    d.dataset.type = type;
    d.setAttribute('aria-hidden', 'true');
    d.style.setProperty('--dot', color || `var(--g-${type})`);
    return d;
  };

  // ---- skeleton ----------------------------------------------------------------------------------
  const bar = el('div', 'tl-toolbar');
  const findBox = el('div', 'gv-find');
  const input = el('input');
  input.type = 'search';
  input.placeholder = 'Search the graph…';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Search the graph');
  const results = el('div', 'gv-results');
  results.hidden = true;
  findBox.append(input, results);

  const typesEl = el('div', 'gv-types');
  typesEl.setAttribute('role', 'group');
  typesEl.setAttribute('aria-label', 'Show types');
  const typeButtons = new Map(M.TYPES.map(([type, label]) => {
    const b = button('tool-btn', '', null);
    b.append(dot(type), label);
    b.addEventListener('click', () => { if (!prefs.hidden.delete(type)) prefs.hidden.add(type); savePrefs(); apply(); });
    typesEl.append(b);
    return [type, b];
  }));
  const mentionsBtn = button('tool-btn', 'Dashed lines: names found in the text', 'Mentions');
  const localBtn = button('tool-btn', 'Show only what is connected to the current item', 'Local graph');
  const depthSel = el('select');
  depthSel.setAttribute('aria-label', 'Local graph depth');
  for (const d of [1, 2, 3]) { const o = el('option', '', d === 1 ? '1 step' : `${d} steps`); o.value = d; depthSel.append(o); }
  const summary = el('span', 'muted');
  summary.setAttribute('role', 'status');
  bar.append(el('h1', '', 'Graph'), findBox, typesEl, mentionsBtn, localBtn, depthSel, el('span', 'spacer'), summary);

  const stage = el('div', 'gv-stage');
  const canvas = el('canvas', 'gv-canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', 'Graph of the book. Arrow keys pan, plus and minus zoom, 0 fits. Use the search box to find and open items.');
  const message = el('p', 'gv-message');
  const legend = el('div', 'gv-legend');
  legend.append(el('span'), 'linked', el('span', 'dash'), 'name mentioned');
  const zoomBar = el('div', 'ftc-zoom');
  zoomBar.setAttribute('role', 'group');
  zoomBar.setAttribute('aria-label', 'Zoom');
  const zOut = button('ftc-zbtn', 'Zoom out', '−');
  const zPct = button('ftc-zpct', 'Reset zoom to 100 percent', '100%');
  const zIn = button('ftc-zbtn', 'Zoom in', '+');
  const zFit = button('ftc-zfit', 'Fit the graph in view', 'Fit');
  zoomBar.append(zOut, zPct, zIn, zFit);
  stage.append(canvas, message, legend, zoomBar);
  root.append(bar, stage);
  const ctx = canvas.getContext('2d');

  // ---- state -------------------------------------------------------------------------------------
  let prefs = { hidden: new Set(), mentions: true, depth: 1 };
  let graph = null, shown = { nodes: [], edges: [] }, near = new Map(), layout = null;
  let positions = new Map();           // node key -> {x, y}, kept across rebuilds
  let center = '';                     // local graph around this node; '' = the whole book
  let current = '';                    // the item last looked at elsewhere in the app
  let cam = { z: 1, x: 0, y: 0 };      // screen = world * z + (x, y)
  let W = 0, H = 0, raf = 0, needFit = true, userMoved = false;
  let hover = '', found = '', picked = 0, drag = null, colors = null;
  const texts = new Map();             // node key -> { text, sig, to } : the mention scan, per document
  let mentions = new Map(), scanToken = 0;

  const active = () => !root.hidden && !!emw.book.id;
  const prefsKey = () => emw.book.key('graph');
  function loadPrefs() {
    prefs = { hidden: new Set(), mentions: true, depth: 1 };
    try {
      const p = JSON.parse(localStorage.getItem(prefsKey()) || '{}');
      prefs.hidden = new Set(Array.isArray(p.hidden) ? p.hidden : []);
      if (p.mentions === false) prefs.mentions = false;
      if ([1, 2, 3].includes(p.depth)) prefs.depth = p.depth;
    } catch { /* first visit */ }
  }
  function savePrefs() {
    try { localStorage.setItem(prefsKey(), JSON.stringify({ hidden: [...prefs.hidden], mentions: prefs.mentions, depth: prefs.depth })); } catch { /* ignore */ }
  }
  const reducedMotion = () => {
    const v = emw.settings.get('reduceMotion');
    return v === null ? window.emwPrefs.osReducedMotion() : !!v;
  };

  // ---- reading text for mentions -------------------------------------------------------------------
  function sources() {
    const out = [];
    for (const c of S.data.chapters) {
      if (c.synopsis) out.push({ key: M.key('chapter', c.id), extra: c.synopsis });
      for (const s of c.scenes) out.push({ key: M.key('scene', s.id), file: s.id, extra: s.description });
    }
    for (const [kind, one] of [['characters', 'character'], ['places', 'place'], ['notes', 'note']]) {
      for (const e of S.data[kind]) out.push({ key: M.key(one, e.id), file: e.id, extra: [e.short, e.legacy].filter(Boolean).join('\n') });
    }
    return out;
  }

  // Reads every text again (so nothing is stale) but only rescans those that changed.
  async function scan() {
    const mine = ++scanToken;
    const lists = [['characters', 'character'], ['places', 'place']].map(([kind, one]) => ({ one, list: S.data[kind] }));
    const sig = lists.map((l) => N.signature(l.list)).join('\n\n');
    const matchers = lists.map((l) => ({ one: l.one, m: N.build(l.list) }));
    const all = sources(), next = new Map();
    let at = performance.now(), failed = 0;
    for (let i = 0; i < all.length; i += 8) {
      const batch = all.slice(i, i + 8);
      const htmls = await Promise.all(batch.map((s) => (s.file ? emw.files.read(s.file).catch(() => { failed++; return ''; }) : '')));
      if (mine !== scanToken) return;
      batch.forEach((s, j) => {
        const text = emw.historyText.textOfHtml(htmls[j]) + '\n' + (s.extra || '');
        let c = texts.get(s.key);
        if (!c || c.text !== text || c.sig !== sig) {
          const to = [];
          for (const { one, m } of matchers) for (const f of N.detect(m, text)) if (!f.maybe) to.push(M.key(one, f.id));
          c = { text, sig, to };
          texts.set(s.key, c);
        }
        if (c.to.length) next.set(s.key, c.to);
      });
      if (performance.now() - at > SLICE_MS) { await new Promise((r) => setTimeout(r)); if (mine !== scanToken) return; at = performance.now(); }
    }
    if (failed) emw.toast('Some text could not be read, so its mentions are missing from the graph.', { ms: 8000 });
    const same = next.size === mentions.size && [...next].every(([k, v]) => (mentions.get(k) || []).join() === v.join());
    if (!same) { mentions = next; rebuild(); }
  }

  // ---- building ------------------------------------------------------------------------------------
  function rebuild() {
    if (!active()) return;
    graph = M.build(S.data, mentions);
    apply();
  }

  // Filters and local view changed (or the graph did): choose what to draw and lay it out.
  function apply() {
    if (!graph) return;
    if (layout) layout.positions(positions);
    if (center && !graph.byKey.has(center)) center = '';
    shown = M.view(graph, { hidden: prefs.hidden, mentions: prefs.mentions, center, depth: prefs.depth });
    near = M.adjacency(shown.edges);
    const previous = layout;
    layout = emw.graphLayout.create(shown.nodes, shown.edges, positions);
    if (previous && previous.overview !== layout.overview) needFit = true;
    for (const [type, b] of typeButtons) b.setAttribute('aria-pressed', String(!prefs.hidden.has(type)));
    mentionsBtn.setAttribute('aria-pressed', String(prefs.mentions));
    localBtn.setAttribute('aria-pressed', String(!!center));
    localBtn.textContent = center ? `Local: ${short(graph.byKey.get(center).label)}` : 'Local graph';
    depthSel.hidden = !center;
    depthSel.value = prefs.depth;
    if (!layout.index.has(hover)) hover = '';
    const links = shown.edges.length;
    summary.textContent = `${shown.nodes.length.toLocaleString()} items, ${links.toLocaleString()} ${links === 1 ? 'connection' : 'connections'}`;
    if (layout.overview) summary.textContent += ' · Hover to see links';
    message.textContent = shown.nodes.length ? '' : 'Nothing to show. Turn a type back on above.';
    if (needFit) userMoved = false;
    request();
  }
  const short = (s) => (s.length > 28 ? s.slice(0, 27) + '…' : s);

  // ---- drawing ---------------------------------------------------------------------------------------
  function readColors() {
    const s = getComputedStyle(root);
    const v = (name) => s.getPropertyValue(name).trim();
    colors = { ink: v('--ink'), muted: v('--muted'), page: v('--page'), accent: v('--accent-edge') || v('--accent'), font: v('--sans') };
    for (const [type] of M.TYPES) colors[type] = v('--g-' + type);
    colors.chapter = v('--accent-edge') || colors.chapter;
  }
  const radius = (n) => Math.min(16, 4 + Math.sqrt((near.get(n.key)?.size || 0)) * 1.4 + (n.type === 'chapter' || n.type === 'family' ? 2 : 0));

  function shape(type, x, y, r) {
    ctx.beginPath();
    if (type === 'chapter') ctx.rect(x - r * .85, y - r * .85, r * 1.7, r * 1.7);
    else if (type === 'place') { ctx.moveTo(x, y - r * 1.2); ctx.lineTo(x + r * 1.2, y); ctx.lineTo(x, y + r * 1.2); ctx.lineTo(x - r * 1.2, y); ctx.closePath(); }
    else if (type === 'note') ctx.roundRect(x - r * .85, y - r, r * 1.7, r * 2, r * .45);
    else if (type === 'tag') { ctx.moveTo(x, y - r * 1.15); ctx.lineTo(x + r * 1.1, y + r * .8); ctx.lineTo(x - r * 1.1, y + r * .8); ctx.closePath(); }
    else ctx.arc(x, y, r, 0, Math.PI * 2);
  }

  function draw() {
    if (!colors) readColors();
    const ratio = window.devicePixelRatio || 1;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!layout) return;
    const { x, y, index } = layout;
    const { z } = cam;
    const sx = (i) => x[i] * z + cam.x, sy = (i) => y[i] * z + cam.y;
    const focus = hover || found;
    const compact = layout.overview && z < 0.35;
    const lit = focus && index.has(focus) ? new Set([focus, ...(near.get(focus) || [])]) : null;

    // Edges in a few batches: far cheaper than one stroke per edge. Those wholly off one side are skipped.
    const lines = (kind, hot) => {
      ctx.beginPath();
      for (const e of shown.edges) {
        if (e.kind !== kind || (!!lit && (e.a === focus || e.b === focus)) !== hot) continue;
        const a = index.get(e.a), b = index.get(e.b);
        const ax = sx(a), ay = sy(a), bx = sx(b), by = sy(b);
        // In a dense zoomed view skip background links whose endpoints are both offscreen.
        if (layout.overview && !hot && (ax < 0 || ax > W || ay < 0 || ay > H)
          && (bx < 0 || bx > W || by < 0 || by > H)) continue;
        if ((ax < 0 && bx < 0) || (ax > W && bx > W) || (ay < 0 && by < 0) || (ay > H && by > H)) continue;
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
    };
    ctx.lineWidth = 1;
    for (const hot of [false, true]) {
      if (hot && !lit) continue;
      if (layout.overview && !hot && compact) continue;
      ctx.strokeStyle = hot ? colors.accent : colors.muted;
      ctx.globalAlpha = hot ? 0.95 : lit ? 0.1 : shown.edges.length > 1500 ? 0.25 : 0.45;
      ctx.setLineDash([]);
      lines('link', hot);
      ctx.setLineDash([4, 4]);
      lines('mention', hot);
    }
    ctx.setLineDash([]);

    // Relationship names on the lines of the hovered item.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = `11px ${colors.font}`;
    ctx.fillStyle = colors.muted;
    ctx.globalAlpha = 1;
    if (lit) for (const e of shown.edges) {
      if (!e.label || (e.a !== focus && e.b !== focus)) continue;
      const a = index.get(e.a), b = index.get(e.b);
      ctx.fillText(e.label, (sx(a) + sx(b)) / 2, (sy(a) + sy(b)) / 2);
    }

    const size = Math.max(.55, Math.min(1.5, z));
    const labels = [];
    const dot = Math.max(1, Math.min(5, z * 36));
    let lastColor;
    ctx.globalAlpha = lit ? 0.2 : 1;
    for (let i = 0; i < shown.nodes.length; i++) {
      const n = shown.nodes[i];
      const px = sx(i), py = sy(i);
      const color = n.color || colors[n.type];
      if (compact && !lit?.has(n.key) && n.key !== current && n.key !== center) {
        if (color !== lastColor) ctx.fillStyle = lastColor = color;
        ctx.fillRect(Math.round(px - dot / 2), Math.round(py - dot / 2), dot, dot);
        continue;
      }
      const r = radius(n) * size;
      if (px < -r - 80 || px > W + r + 80 || py < -r - 30 || py > H + r) continue;
      const dim = lit && !lit.has(n.key);
      ctx.globalAlpha = dim ? 0.2 : 1;
      lastColor = null;
      shape(n.type, px, py, r);
      if (n.type === 'family') { ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.fillStyle = colors.page; ctx.fill(); ctx.stroke(); }
      else { ctx.fillStyle = color; ctx.fill(); }
      if (n.key === focus || n.key === center || n.key === current) {
        ctx.beginPath();
        ctx.arc(px, py, r * 1.25 + 4, 0, Math.PI * 2);
        ctx.lineWidth = n.key === focus ? 2 : 1;
        ctx.strokeStyle = colors.accent;
        ctx.stroke();
      }
      if (compact) ctx.globalAlpha = lit ? 0.2 : 1;
      // Names appear as you zoom in; the best-connected ones first. A highlighted group is always named.
      const important = n.key === center || n.key === current || (lit && lit.has(n.key));
      if (!dim && (important || z > 1.05 || (z > .6 && (near.get(n.key)?.size || 0) > 2) || shown.nodes.length <= 60)) {
        const ringed = n.key === focus || n.key === center || n.key === current;
        labels.push([important, short(n.label), px, py + (ringed ? r * 1.25 + 7 : r + 3)]);
      }
    }

    // Later labels give way rather than overprint. Important ones are placed first.
    ctx.globalAlpha = 1;
    ctx.font = `12px ${colors.font}`;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = colors.page;
    ctx.fillStyle = colors.ink;
    const taken = new Set();
    let count = 0;
    for (const [important, text, px, py] of labels.sort((a, b) => b[0] - a[0])) {
      if (count >= 250) break;
      const half = text.length * 3, cells = [];
      for (let gx = Math.floor((px - half) / 40); gx <= Math.floor((px + half) / 40); gx++) cells.push(gx + ',' + Math.round(py / 14));
      if (!important && cells.some((c) => taken.has(c))) continue;
      cells.forEach((c) => taken.add(c));
      ctx.strokeText(text, px, py);
      ctx.fillText(text, px, py);
      count++;
    }
  }

  // One frame: move the layout for a few milliseconds, then draw. Stops by itself once settled.
  function frame() {
    raf = 0;
    if (!active() || !layout) return;
    const still = reducedMotion();
    const until = performance.now() + SLICE_MS;
    // With reduced motion nothing is shown moving: work it out in slices, then draw the result.
    while (!layout.settled()) { layout.tick(); if (!still || performance.now() > until) break; }
    if (still && !layout.settled()) {
      message.textContent = 'Arranging…';
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      request();
      return;
    }
    if (message.textContent === 'Arranging…') message.textContent = '';
    if (!W || !H) return; // ResizeObserver requests the first frame once measurable.
    if (needFit && !userMoved) { fit(false); if (layout.settled()) needFit = false; }
    draw();
    if (!layout.settled()) request();
  }
  function request() { if (!raf && active()) raf = requestAnimationFrame(frame); }

  // ---- camera ------------------------------------------------------------------------------------------
  function showZoom() { zPct.textContent = Math.round(cam.z * 100) + '%'; }
  function fit(redraw = true) {
    if (!layout || !shown.nodes.length || !W) return;
    const { x, y } = layout;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < shown.nodes.length; i++) { x0 = Math.min(x0, x[i]); x1 = Math.max(x1, x[i]); y0 = Math.min(y0, y[i]); y1 = Math.max(y1, y[i]); }
    const z = Math.max(Z_MIN, Math.min(1.4, (W - 120) / (x1 - x0 || 1), (H - 140) / (y1 - y0 || 1)));
    cam = { z, x: W / 2 - ((x0 + x1) / 2) * z, y: (H - 30) / 2 - ((y0 + y1) / 2) * z };
    showZoom();
    if (redraw) request();
  }
  function zoomAt(z, px, py) {
    z = Math.max(Z_MIN, Math.min(Z_MAX, z));
    const k = z / cam.z;
    cam = { z, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k };
    userMoved = true;
    showZoom();
    request();
  }
  function pan(dx, dy) { cam.x += dx; cam.y += dy; userMoved = true; request(); }
  function centreOn(k) {
    const i = layout && layout.index.get(k);
    if (i === undefined) return;
    if (cam.z < .9) cam.z = .9;
    cam.x = W / 2 - layout.x[i] * cam.z;
    cam.y = H / 2 - layout.y[i] * cam.z;
    userMoved = true;
    showZoom();
    request();
  }

  // ---- opening and local graph ------------------------------------------------------------------------
  const KIND = { character: 'characters', place: 'places', note: 'notes', tag: 'tags' };
  function openNode(k) {
    const n = graph && graph.byKey.get(k);
    if (!n) return;
    if (n.type === 'chapter' || n.type === 'scene') emw.actions.openScene(n.id);
    else if (n.type === 'family') emw.familyTree.open(n.id);
    else emw.openEntity(KIND[n.type], n.id);
  }
  function setCenter(k) {
    center = k;
    needFit = true;
    apply();
  }
  function localToggle() {
    if (center) return setCenter('');
    const k = (found && graph.byKey.has(found) && found) || (graph.byKey.has(current) && current);
    if (k) setCenter(k);
    else emw.toast('Open a scene, character or other item first, or search for one here');
  }

  // ---- pointer -------------------------------------------------------------------------------------------
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  function hit(p) {
    if (!layout) return '';
    let best = '', bestD = Infinity;
    const size = Math.max(.55, Math.min(1.5, cam.z));
    shown.nodes.forEach((n, i) => {
      const dx = layout.x[i] * cam.z + cam.x - p.x, dy = layout.y[i] * cam.z + cam.y - p.y;
      const d = dx * dx + dy * dy;
      if (d < bestD && d < (radius(n) * size + 4) ** 2) { bestD = d; best = n.key; }
    });
    return best;
  }
  const setHover = (k) => {
    canvas.classList.toggle('over', !!k);
    if (k === hover) return;
    hover = k;
    canvas.title = k ? graph.byKey.get(k).label : '';
    request();
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    canvas.focus();
    const p = local(e);
    drag = { key: e.button === 0 ? hit(p) : '', start: p, last: p, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = local(e);
    if (!drag) return setHover(hit(p));
    if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 4) return;
    drag.moved = userMoved = true;
    if (drag.key && layout.index.has(drag.key)) {
      layout.hold(layout.index.get(drag.key), (p.x - cam.x) / cam.z, (p.y - cam.y) / cam.z);
      if (!reducedMotion()) layout.reheat(0.15);
      setHover(drag.key);
      request();
    } else {
      canvas.classList.add('panning');
      pan(p.x - drag.last.x, p.y - drag.last.y);
    }
    drag.last = p;
  });
  function endDrag(e, cancelled) {
    if (!drag) return;
    const d = drag;
    drag = null;
    canvas.classList.remove('panning');
    if (layout) layout.hold(-1);
    if (cancelled || d.moved || e.button !== 0) return;
    if (d.key) openNode(d.key);
    else if (found) { found = ''; input.value = ''; request(); }   // a click on the background ends a search highlight
  }
  canvas.addEventListener('pointerup', (e) => endDrag(e, false));
  canvas.addEventListener('pointercancel', (e) => endDrag(e, true));
  canvas.addEventListener('pointerleave', () => { if (!drag) setHover(''); });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const k = hit(local(e));
    emw.menu(e.clientX, e.clientY, k
      ? [{ label: 'Open', strong: true, run: () => openNode(k) }, { label: 'Show local graph', run: () => setCenter(k) }]
      : [{ label: 'Fit to view', run: () => { userMoved = true; fit(); } }, ...(center ? [{ label: 'Show the whole book', run: () => setCenter('') }] : [])]);
  });
  // The same wheel behaviour as the family tree: scroll pans, Ctrl or a pinch zooms.
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const p = local(e);
    if (e.ctrlKey) zoomAt(cam.z * Math.pow(1.0015, -e.deltaY), p.x, p.y);
    else pan(-(e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX), -(e.shiftKey && !e.deltaX ? 0 : e.deltaY));
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (step) pan(...step);
    else if (e.key === '+' || e.key === '=') zoomAt(cam.z * 1.2, W / 2, H / 2);
    else if (e.key === '-') zoomAt(cam.z / 1.2, W / 2, H / 2);
    else if (e.key === '0') { userMoved = true; fit(); }
    else if (e.key === 'Enter' && found) openNode(found);
    else if (e.key === 'Escape' && (found || center)) { if (found) { found = ''; input.value = ''; request(); } else setCenter(''); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  // ---- search ------------------------------------------------------------------------------------------------
  function listResults() {
    const list = M.search(shown.nodes, input.value).slice(0, 12);
    picked = Math.min(picked, Math.max(0, list.length - 1));
    results.hidden = !input.value.trim();
    found = list[picked] ? list[picked].key : '';
    results.replaceChildren(...(list.length ? list.map((n, i) => {
      const b = button('', '', null);
      b.setAttribute('aria-selected', String(i === picked));
      b.append(dot(n.type, n.color), el('b', '', n.label), el('span', 'muted', n.type));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => choose(n.key));
      return b;
    }) : [el('p', 'muted', 'No matches in what is shown')]));
    request();
  }
  function choose(k) {
    found = k;
    results.hidden = true;
    canvas.focus();
    centreOn(k);
  }
  input.addEventListener('input', () => { picked = 0; listResults(); });
  input.addEventListener('focus', () => { if (input.value) listResults(); });
  input.addEventListener('blur', () => { results.hidden = true; });
  input.addEventListener('keydown', (e) => {
    const n = M.search(shown.nodes, input.value).slice(0, 12).length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (n) { picked = (picked + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; listResults(); } }
    else if (e.key === 'Enter') { if (found) choose(found); }
    else if (e.key === 'Escape') { input.value = ''; found = ''; results.hidden = true; request(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  // ---- controls ------------------------------------------------------------------------------------------------
  mentionsBtn.addEventListener('click', () => { prefs.mentions = !prefs.mentions; savePrefs(); apply(); });
  localBtn.addEventListener('click', localToggle);
  depthSel.addEventListener('change', () => { prefs.depth = Number(depthSel.value); savePrefs(); needFit = true; apply(); });
  zIn.addEventListener('click', () => zoomAt(cam.z * 1.25, W / 2, H / 2));
  zOut.addEventListener('click', () => zoomAt(cam.z / 1.25, W / 2, H / 2));
  zPct.addEventListener('click', () => zoomAt(1, W / 2, H / 2));
  zFit.addEventListener('click', () => { userMoved = true; fit(); });

  new ResizeObserver(() => {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    if (W) { cam.x += (w - W) / 2; cam.y += (h - H) / 2; }
    W = w; H = h;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    request();
  }).observe(stage);
  // Theme and accent are attributes and custom properties on <html>; re-read the colours when they change.
  new MutationObserver(() => { colors = null; request(); }).observe(document.documentElement, { attributes: true });

  // ---- keeping up with the app -----------------------------------------------------------------------------------
  // What was being looked at when the writer left another view is the "current item".
  let lastView = 'home';
  function noteCurrent(view) {
    let k = '';
    if (view === 'characters' && emw.familyTree.active()) { const f = emw.familyTree.selected(); if (f) k = M.key('family', f); }
    else if (Object.values(KIND).includes(view)) { const id = emw.selectedEntity(view); if (id) k = M.key(S.KIND_ONE[view], id); }
    else if (view === 'manuscript') { const d = emw.curDoc(); if (d) k = M.key(d.kind, d.item.id); }
    if (k) current = k;
  }

  async function enter() {
    if (!current) noteCurrent('manuscript');
    rebuild();
    try { await emw.actions.flush(); await scan(); } catch { emw.toast('Name mentions could not be worked out.', { ms: 8000 }); }
  }
  function leave() {
    scanToken++;
    cancelAnimationFrame(raf);
    raf = 0;
    drag = null;
    hover = found = '';
    input.value = '';
    results.hidden = true;
    if (layout) { layout.hold(-1); layout.positions(positions); }
  }
  emw.onView((name) => {
    noteCurrent(lastView);
    const was = lastView;
    lastView = name;
    if (name === 'graph') { if (center) center = current || center; enter(); }
    else if (was === 'graph') leave();
  });
  let timer = 0;
  S.on(() => { if (active()) { clearTimeout(timer); timer = setTimeout(() => { if (active()) { rebuild(); scan(); } }, 120); } });
  emw.book.onSwitch(() => {
    leave();
    clearTimeout(timer);
    graph = layout = null;
    shown = { nodes: [], edges: [] };
    positions = new Map();
    mentions = new Map();
    texts.clear();
    center = current = found = '';
    lastView = 'home';
    input.value = '';
    needFit = true;
    userMoved = false;
    if (emw.book.id) loadPrefs();
  });

  const onGraph = () => emw.view() === 'graph' && !document.querySelector('dialog[open]');
  emw.actions.graphFit = () => { if (onGraph()) { userMoved = true; fit(); } };
  emw.actions.graphLocal = () => { if (onGraph() && graph) localToggle(); };
  emw.actions.graphSearch = () => { if (onGraph()) { input.focus(); input.select(); } };
  emw.keys.register({ id: 'graphSearch', label: 'Search the graph', group: 'View', when: onGraph });
  emw.keys.register({ id: 'graphLocal', label: 'Local graph on or off', group: 'View', when: onGraph });
  emw.keys.register({ id: 'graphFit', label: 'Fit graph in view', group: 'View', when: onGraph });
})();
