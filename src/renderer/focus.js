// Distraction-free mode: full screen with only the manuscript page. Nothing about the layout is
// changed, only covered by CSS (html.focus-mode), so leaving puts everything back as it was.
(() => {
  'use strict';
  const emw = window.emw;
  const root = document.documentElement;
  const save = document.getElementById('focus-save');
  const stSave = document.getElementById('st-save');
  const manuscript = document.getElementById('view-manuscript');
  // The only shortcuts that act while writing distraction-free. Everything else does nothing.
  const ALLOWED = new Set(['undo', 'redo', 'selectAll', 'save', 'focusMode']);
  let on = false;
  let from = '';   // the view to go back to

  // A failed save is never silent: toasts are held back, so this small note says it instead. It stays
  // until the save state is good again, even while typing changes the footer to "Saving…".
  function paintSave() {
    const t = stSave.textContent;
    if (t === 'Not saved') save.hidden = false;
    else if (t !== 'Saving…') save.hidden = true;
  }
  new MutationObserver(paintSave).observe(stSave, { childList: true, characterData: true, subtree: true });

  function enter() {
    if (on || !(emw.book && emw.book.id) || document.querySelector('dialog[open]')) return;
    const was = emw.view();
    emw.showView('manuscript');
    const d = emw.curDoc && emw.curDoc();
    if (!d || d.kind !== 'scene') {
      if (was !== 'manuscript') emw.showView(was);
      emw.toast('Open a scene first, then start distraction-free mode.', { ms: 3500 });
      return;
    }
    from = was;
    emw.find?.close();
    emw.goals?.close();
    on = true;
    emw.hideToast();
    root.classList.add('focus-mode');
    paintSave();
    emw.editor.restore();
    Promise.resolve(window.api.setFocusMode(true)).catch(() => {});
  }

  function leave() {
    if (!on) return;
    on = false;
    document.querySelector('.ctx')?.remove();
    root.classList.remove('focus-mode');
    Promise.resolve(window.api.setFocusMode(false)).catch(() => {});
    if (from && from !== 'manuscript') emw.showView(from); else emw.editor.restore();
    emw.releaseToast();
  }

  const toggle = () => (on ? leave() : enter());
  emw.focusMode = { get on() { return on; }, enter, leave, allows: (id) => ALLOWED.has(id) };
  emw.actions.focusMode = toggle;
  emw.keys.register({ id: 'focusMode', label: 'Distraction-free mode', group: 'View', keys: /Mac/.test(navigator.platform) ? 'Ctrl+MacCtrl+F' : 'F11' });
  // Keys pressed with the focus outside the page must not reach hidden controls.
  manuscript.addEventListener('focusin', (e) => { if (on && e.target.closest('#hierarchy, #inspector, #ribbon')) emw.editor.restore(); });
  window.api.onFocusModeLeft(() => leave());
  emw.book.onSwitch(() => leave());
})();
