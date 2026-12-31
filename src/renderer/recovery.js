// Shown instead of opening a book whose book.json is damaged, unreadable or missing.
(() => {
  'use strict';
  const emw = window.emw;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  emw.recover = (info) => {
    const dlg = el('dialog', 'recovery');
    dlg.setAttribute('aria-label', 'Recover this book');
    const why = { invalid: 'has an invalid book structure', damaged: 'is damaged', unreadable: 'cannot be read', missing: 'is missing' }[info.reason] || 'is damaged';
    dlg.append(el('h2', '', `“${info.title}” could not be opened`),
      el('p', '', `Its book.json file ${why}. Nothing has been changed. ` + (info.snapshots.length
        ? 'Restore the chapter list from a snapshot; text files that still exist are kept as they are.'
        : 'There is no snapshot to restore from. You can start a blank chapter list; your text files stay in the book folder.')));
    const list = el('div', 'recovery-list');
    const done = () => { dlg.close(); };
    const run = async (choice) => {
      dlg.inert = true;
      try {
        await window.api.bookRecover(info.id, choice);
        done();
        if (await emw.book.open(info.id)) emw.showView('manuscript');
      } catch (err) {
        dlg.inert = false;
        emw.toast(String((err && err.message) || 'That did not work. Nothing was changed.').replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), { ms: 8000 });
      }
    };
    const button = (text, fn, cls) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; };
    for (const s of info.snapshots) {
      list.append(button(`${s.label} · ${new Date(s.createdAt).toLocaleString()} · ${s.words.toLocaleString()} words`, () => run({ snapshot: s.id })));
    }
    const actions = el('div', 'recovery-actions');
    actions.append(
      button('Browse backups', () => { done(); emw.settings.open('backups'); }),
      button('Show in folder', () => window.api.revealBook(info.id)),
      button('Start blank', () => run({ blank: true })),
      button('Cancel', done, 'primary'));
    dlg.append(list, actions);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  };
})();
