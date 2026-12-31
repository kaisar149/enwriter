(() => {
  'use strict';
  const { emw, api } = window;
  const model = emw.compilation;
  const get = name => document.getElementById('compile-' + name);
  const dialog = document.getElementById('compile');
  const grid = dialog.querySelector('.compile-grid');
  const status = get('status');
  const save = get('save');
  const docx = get('docx');
  let manuscript;
  const review = get('review');
  const preview = get('preview');
  const checks = ['title', 'number', 'titles'];
  const fields = ['front', 'back'];
  const presets = emw.presetPanel;
  let bookId, key, chapters, missing, customOrder, customSelection, job, focus;

  function options() {
    const settings = {};
    for (const name of checks) settings[name] = get(name).checked;
    for (const name of fields) settings[name] = get(name).value;
    return settings;
  }

  function update() {
    const selected = chapters.flatMap(ch => ch.scenes.filter(s => s.included));
    preview.textContent = get('warnings').textContent = '';
    save.disabled = true;
    manuscript = null;
    docx.disabled = true;
    docx.hidden = presets.layout().base === 'ebook';
    review.disabled = !selected.length;
    status.textContent = selected.length ? selected.length + ' selected · Preview to count words' : 'Select at least one scene.';
    const settings = { ...options(), ...presets.settings() };
    presets.show(chapters, settings);
    if (customOrder) settings.order = chapters.flatMap(ch => [ch.id, ...ch.scenes.map(s => s.id)]);
    if (customSelection) settings.included = selected.map(s => s.id).concat(missing);
    try { localStorage.setItem(key, JSON.stringify(settings)); }
    catch { status.textContent += ' Settings could not be remembered.'; }
  }

  function tree() {
    const list = get('tree');
    list.replaceChildren();
    get('missing').textContent = missing.length
      ? missing.length + ' previously selected scene(s) no longer available. Review the selection or reset with Whole book.' : '';
    function row(items, index, chapter, syncParent) {
      const item = items[index];
      const line = document.createElement('div');
      line.className = 'compile-row ' + (chapter ? 'chapter' : 'scene');
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = !!item.included;
      label.append(check, item.title);
      line.append(label);
      list.append(line);
      const children = [];
      function sync() {
        const n = item.scenes.filter(s => s.included).length;
        check.checked = n > 0 && n === item.scenes.length;
        check.indeterminate = n > 0 && !check.checked;
        check.disabled = !item.scenes.length;
      }
      check.onchange = () => {
        if (chapter) {
          item.scenes.forEach((s, i) => { children[i].checked = s.included = check.checked; });
        } else {
          item.included = check.checked;
          syncParent();
        }
        customSelection = true;
        update();
      };
      for (const step of [-1, 1]) {
        const button = document.createElement('button');
        const dest = index + step;
        button.textContent = step < 0 ? '↑' : '↓';
        button.title = 'Move ' + item.title + (step < 0 ? ' up' : ' down');
        button.setAttribute('aria-label', button.title);
        button.disabled = !items[dest];
        button.onclick = () => {
          [items[index], items[dest]] = [items[dest], item];
          customOrder = true;
          tree();
          update();
          const moved = [...list.querySelectorAll('.compile-row')].find(el => el.dataset.id === item.id);
          moved.querySelector('input:not(:disabled),button:not(:disabled)')?.focus();
          status.textContent = item.title + ' moved to position ' + (dest + 1) + ' of ' + items.length + '.';
        };
        line.append(button);
      }
      line.dataset.id = item.id;
      if (chapter) {
        sync();
        item.scenes.forEach((s, i) => children.push(row(item.scenes, i, false, sync)));
      }
      return check;
    }
    chapters.forEach((ch, i) => row(chapters, i, true));
  }

  function reset(saved = {}) {
    ({ chapters, missing } = model.selection(emw.store.data, saved));
    customOrder = Array.isArray(saved.order);
    customSelection = Array.isArray(saved.included);
    tree();
    update();
  }
  get('reset').onclick = () => reset();
  get('none').onclick = () => reset({ included: [], order: customOrder
    ? chapters.flatMap(ch => [ch.id, ...ch.scenes.map(s => s.id)]) : undefined });
  for (const name of [...checks, ...fields]) get(name).oninput = update;

  function busy(active) {
    grid.inert = active;
    review.disabled = active;
    save.disabled = active || !preview.textContent;
    docx.disabled = active || !manuscript;
    get('close').textContent = active ? 'Cancel' : 'Close';
    if (active) get('close').focus();
  }

  async function run(format) {
    if (job) return;
    if (!format) {
      manuscript = null;
      preview.textContent = get('warnings').textContent = '';
    }
    const current = job = new AbortController();
    const { signal } = current;
    busy(true);
    try {
      if (format === 'docx') {
        status.textContent = 'Saving DOCX…';
        const ok = await api.saveDocx(bookId, manuscript);
        status.textContent = ok ? 'DOCX saved.' : 'Save cancelled.';
      } else if (format === 'html') {
        status.textContent = 'Saving proof…';
        const ok = await api.saveProof(bookId, preview.textContent);
        status.textContent = ok ? 'Proof saved.' : 'Save cancelled.';
      } else {
        status.textContent = 'Saving latest edits…';
        if (!await emw.book.flushPending()) throw Error('Save failed. Retry before compiling.');
        signal.throwIfAborted();
        const settings = options();
        settings.layout = presets.layout();
        settings.title = settings.title ? emw.book.title : '';
        const result = await model.compile(chapters, settings, async id => {
          if (bookId !== emw.book.id) throw Error('Book changed.');
          return api.readChapter(id);
        }, signal, (i, n) => { status.textContent = 'Reading scene ' + i + ' of ' + n; });
        signal.throwIfAborted();
        preview.textContent = model.proof(result);
        manuscript = result.layout.base === 'ebook' ? null : {
          bookTitle: emw.book.title, title: result.title, front: result.front, back: result.back,
          layout: result.layout, chapters: result.chapters.map(({ heading, scenes }) =>
            ({ heading, scenes: scenes.map(({ html }) => ({ html })) }))
        };
        get('warnings').textContent = result.warnings.join('\n');
        status.textContent = result.chapters.length + ' chapters · ' + result.words.toLocaleString() + ' manuscript words';
      }
    } catch (err) {
      status.textContent = signal.aborted ? 'Cancelled.' : err.message;
    } finally {
      job = null;
      busy(false);
      if (dialog.open) (format || !preview.textContent ? review : save).focus();
    }
  }
  review.onclick = () => run();
  save.onclick = () => run('html');
  docx.onclick = () => run('docx');
  function cancel() {
    if (!job) return dialog.close();
    job.abort();
    if (preview.textContent) api.cancelProof();
  }
  get('close').onclick = cancel;
  dialog.oncancel = e => { e.preventDefault(); cancel(); };
  dialog.onclose = () => {
    presets.close();
    manuscript = null;
    preview.textContent = get('warnings').textContent = '';
    get('tree').replaceChildren();
    get('front').value = get('back').value = '';
    focus?.focus();
  };
  emw.book.onSwitch(() => {
    if (dialog.open) { cancel(); dialog.close(); }
  });
  emw.actions.compile = () => {
    if (!emw.book.id) return emw.toast('Open a book to compile a manuscript.');
    if (job || dialog.open) return;
    focus = document.activeElement;
    bookId = emw.book.id;
    key = 'emwriter.compile.' + emw.book.compileKey;
    let saved;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch { /* start with the whole book */ }
    saved ||= {};
    for (const name of checks) get(name).checked = saved[name] ?? (name !== 'title');
    get('front').value = saved.front || '';
    get('back').value = saved.back || '';
    presets.open(saved, update);
    reset(saved);
    dialog.showModal();
    get('reset').focus();
  };
  emw.keys.register({ id: 'compile', label: 'Compile & Export', group: 'File', keys: 'Ctrl+Shift+E' });
})();
