(() => {
  'use strict';
  const { emw } = window;
  const P = emw.presets;
  const storageKey = 'emwriter.layoutPresets.v1';
  const get = id => document.getElementById('preset-' + id);
  const picker = document.getElementById('compile-preset');
  const info = get('info');
  const sample = get('sample');
  let list, active, style, drafts, change, request = 0;

  function refresh(message) {
    const dirty = JSON.stringify(style) !== JSON.stringify(P.layout(active.base, active.style));
    if (dirty) drafts[active.id] = style;
    else delete drafts[active.id];
    get('rename').disabled = !active.style;
    get('save').disabled = !dirty;
    get('reset').disabled = !dirty;
    info.textContent = message || (dirty ? 'Changes apply to this book. Save to reuse them.' :
      active.base === 'ebook' ? 'Readers control typeface and page size.' : 'Print layout for DOCX and PDF.');
  }

  function choose(item, message) {
    active = item;
    style = P.layout(item.base, drafts[item.id] || item.style);
    picker.replaceChildren(...list.map(p => new Option(p.name, p.id)));
    picker.value = item.id;
    const fields = get('fields');
    fields.replaceChildren();
    for (const [key, [name, values]] of Object.entries(P.fields(item.base))) {
      const label = document.createElement('label');
      const select = document.createElement('select');
      select.id = key === 'separator' ? 'compile-separator' : 'preset-' + key;
      for (const value of values) select.add(new Option(value || 'Blank line', value));
      select.value = style[key];
      select.onchange = () => {
        style[key] = select.value;
        refresh();
        change();
      };
      label.append(name, select);
      fields.append(label);
    }
    refresh(message);
  }

  function open(saved, update) {
    change = update;
    let records;
    try { records = JSON.parse(localStorage.getItem(storageKey)); } catch { /* use built-ins */ }
    list = P.library(records);
    drafts = {};
    for (const item of list) {
      const draft = saved.drafts?.[item.id];
      if (draft) drafts[item.id] = P.layout(item.base, draft);
    }
    // Preserve the book's scene break from the first compilation release.
    if (!saved.preset && typeof saved.separator === 'string') drafts.standard = { separator: saved.separator };
    choose(list.find(p => p.id === saved.preset) || list[0]);
  }

  picker.onchange = () => {
    choose(list.find(item => item.id === picker.value));
    change();
  };
  get('reset').onclick = () => {
    delete drafts[active.id];
    choose(active, 'Restored ' + active.name + ' settings.');
    change();
    picker.focus();
  };

  async function edit(action) {
    const source = active;
    const duplicate = action === 'copy' || !source.style;
    let name = source.name;
    if (duplicate || action === 'rename') {
      name = await emw.ask({ message: duplicate ? 'Name the new preset' : 'Rename this preset',
        input: duplicate ? name + ' copy' : name, okLabel: duplicate ? 'Create' : 'Rename' });
      if (name === null || source !== active || !document.getElementById('compile').open) return;
    }
    try {
      const id = duplicate ? 'custom-' + crypto.randomUUID() : source.id;
      const item = P.custom(id, name, action === 'rename' ? source.style : style);
      if (list.some(p => p.id !== id && p.name.toLowerCase() === item.name.toLowerCase()))
        throw Error('Choose a different preset name.');
      const next = duplicate ? [...list, item] : list.map(p => p.id === id ? item : p);
      localStorage.setItem(storageKey, JSON.stringify(next.filter(p => p.style)));
      list = next;
      if (action !== 'rename') delete drafts[id];
      choose(item, 'Saved ' + item.name + '.');
      change();
      picker.focus();
    } catch (err) { info.textContent = err.message; }
  }
  for (const action of ['copy', 'save', 'rename']) get(action).onclick = () => edit(action);

  // Rebuild the sample from text and emphasis only. Never change the editor DOM
  // or inherit its display font, foreground colour or paragraph measurements.
  function excerpt(html) {
    const template = document.createElement('template');
    template.innerHTML = emw.sanitize(html, { stored: true });
    const fragment = document.createDocumentFragment();
    let remaining = 480;
    function append(node, parent) {
      if (remaining <= 0) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const part = node.data.slice(0, remaining);
        parent.append(part + (part.length < node.length ? '…' : ''));
        remaining -= part.length;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.localName;
      if (tag === 'br') { parent.append(document.createElement('br')); return; }
      const target = document.createElement(/^(p|div|li|blockquote|h[1-6])$/.test(tag) ? 'div' : 'span');
      if (['b','strong'].includes(tag) || /bold|[6-9]00/.test(node.style.fontWeight)) target.style.fontWeight = 'bold';
      if (['i','em'].includes(tag) || /italic|oblique/.test(node.style.fontStyle)) target.style.fontStyle = 'italic';
      if (tag === 'u' || node.style.textDecoration.includes('underline')) target.style.textDecoration = 'underline';
      for (const child of node.childNodes) {
        append(child, target);
        if (!remaining) break;
      }
      parent.append(target);
    }
    for (const child of template.content.childNodes) append(child, fragment);
    return fragment;
  }

  function paint(chapter, bodies, options) {
    const page = document.createElement('div');
    const print = style.base !== 'ebook';
    page.className = print ? 'layout-page print' : 'layout-page ebook';
    function add(cls, text) {
      const el = document.createElement('div');
      el.className = cls;
      el.append(text);
      page.append(el);
      return el;
    }
    const heading = [options.number ? 'Chapter 1' : '', options.titles ? chapter.title : ''].filter(Boolean).join(' — ');
    if (print) {
      const width = { Letter: 8.5, A4: 8.27, A5: 5.83 }[style.paper];
      page.style.paddingInline = (100 * Number(style.margin) / width) + '%';
      page.style.fontFamily = style.font + ', serif';
      page.style.fontSize = style.size + 'pt';
      page.style.lineHeight = style.spacing;
      page.style.setProperty('--indent', style.indent + 'in');
      const running = style.header === 'Book title' ? emw.book.title : style.header === 'Chapter heading' ? heading : '';
      const header = add('sample-running', running);
      if (style.pages === 'Top right') {
        const num = document.createElement('span');
        num.textContent = '1';
        header.append(num);
      }
      if (style.start === 'New page') header.style.marginBottom = '2em';
    } else page.style.setProperty('--paragraph-gap', style.gap + 'em');
    if (heading) {
      const title = add('sample-heading', heading);
      title.style.textAlign = style.heading === 'Left' ? 'left' : 'center';
      if (style.heading === 'Small caps') title.style.fontVariant = 'small-caps';
    }
    add('sample-prose', bodies[0]);
    add('sample-break', style.separator || '\u00a0');
    if (bodies[1]) add('sample-prose', bodies[1]);
    if (print && style.pages === 'Bottom center') add('sample-number', '1');
    sample.replaceChildren(page);
  }

  async function show(chapters, options) {
    const token = ++request;
    const chapter = chapters.find(ch => ch.scenes.some(s => s.included));
    if (!chapter) { sample.textContent = 'Select a scene to preview the layout.'; return; }
    const bodies = [];
    try {
      for (const scene of chapter.scenes) {
        if (!scene.included) continue;
        const html = emw.curDoc()?.item.id === scene.id ? emw.editor.html() : await emw.files.read(scene.id);
        if (token !== request) return;
        if (emw.historyText.textOfHtml(html).trim()) bodies.push(excerpt(html));
        if (bodies.length === 2) break;
      }
      if (bodies.length) paint(chapter, bodies, options);
      else sample.textContent = 'The first selected chapter has no text.';
    } catch { if (token === request) sample.textContent = 'Unable to read the chapter sample.'; }
  }

  emw.presetPanel = {
    open, show,
    close() { request++; sample.replaceChildren(); },
    settings: () => ({ preset: active.id, drafts }),
    layout: () => ({ ...style })
  };
})();
