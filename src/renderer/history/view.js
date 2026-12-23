// The History tab and the export dialog.
(() => {
  'use strict';
  const emw = window.emw;
  const S = emw.store;
  const root = document.getElementById('hs-root');
  let panel = null;
  let token = 0;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const message = (t) => { const p = el('p', 'hs-note', t); p.style.padding = '16px 24px'; root.replaceChildren(p); };
  const errText = (e) => String((e && e.message) || '').replace(/^Error invoking remote method '[^']*': (Error: )?/, '');

  async function load() {
    const mine = ++token;
    const tab = panel && panel.tab;
    if (panel) panel.stop();
    message('Reading the history…');
    try {
      await emw.actions.flush();
      const data = await window.api.historyLoad();
      if (mine !== token) return;
      panel = emw.historyPanel(root, { records: data.records, head: data.head, integrity: { problems: data.problems } });
      if (tab) panel.show(tab);
    } catch (err) { if (mine === token) message(errText(err) || 'The history could not be read.'); }
  }

  function check(box, label, on) {
    const l = el('label', 'hs-check');
    const i = el('input');
    i.type = 'checkbox';
    i.checked = !!on;
    l.append(i, document.createTextNode(' ' + label));
    box.append(l);
    return i;
  }

  function exportDialog() {
    const dlg = el('dialog', 'hs-export');
    dlg.setAttribute('aria-label', 'Export writing history');
    dlg.append(el('h2', '', 'Export writing history'),
      el('p', 'hs-bad', 'The report includes deleted text and earlier drafts of the chapters you choose. Read it before you share it.'));
    const chapters = el('div', 'hs-choices');
    const picks = S.data.chapters.map((c, i) => [c.id, check(chapters, c.title.trim() || `Chapter ${i + 1}`, true)]);
    const extras = el('div', 'hs-choices');
    const descriptions = check(extras, 'Chapter synopses and scene descriptions', false);
    const notes = S.data.notes.map((x) => [x.id, check(extras, 'Note: ' + (x.name || 'Untitled'), false)]);
    const actions = el('div', 'recovery-actions');
    const cancel = el('button', '', 'Cancel');
    const go = el('button', 'primary', 'Export…');
    cancel.type = go.type = 'button';
    cancel.addEventListener('click', () => dlg.close());
    go.addEventListener('click', async () => {
      const ids = (list) => list.filter(([, i]) => i.checked).map(([id]) => id);
      if (!ids(picks).length) { emw.toast('Choose at least one chapter'); return; }
      go.disabled = true;
      try {
        await emw.actions.flush();
        const r = await window.api.historyExport({ chapterIds: ids(picks), descriptions: descriptions.checked, noteIds: ids(notes) });
        if (r.ok) { dlg.close(); emw.toast('Report exported. Date its final hash: see Integrity.', { ms: 9000, action: { label: 'Show', run: () => { if (panel) panel.show('Integrity'); } } }); }
        else if (r.error) emw.toast(r.error);
      } catch (err) { emw.toast(errText(err) || 'The report could not be saved.', { ms: 8000 }); }
      go.disabled = false;
    });
    actions.append(cancel, go);
    dlg.append(el('h3', '', 'Chapters'), chapters, el('h3', '', 'Also include (private, off unless ticked)'), extras, actions);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  document.getElementById('hs-refresh').addEventListener('click', load);
  document.getElementById('hs-export').addEventListener('click', exportDialog);
  emw.actions.exportHistory = () => { if (emw.book.id) exportDialog(); };
  emw.onView((name) => {
    if (name === 'history') load();
    else if (panel) panel.stop();
  });
  emw.book.onSwitch(() => { token++; if (panel) panel.stop(); panel = null; root.replaceChildren(); });
})();
