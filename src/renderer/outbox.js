// Unsaved writes. An entry stays here until its write succeeds; a failed one is shown and retried.
(() => {
  'use strict';
  const emw = window.emw = window.emw || {};
  const entries = new Map();   // key -> { run, value }
  let chain = Promise.resolve();
  let timer = 0;
  let delay = 2000;
  let failing = false;

  async function attempt() {
    let ok = true;
    // Include edits queued during I/O, but leave failures for the retry timer.
    while (ok && entries.size) {
      for (const [key, entry] of [...entries]) {
        if (entries.get(key) !== entry) continue;
        try {
          await entry.run();
          if (entries.get(key) === entry) entries.delete(key);
        } catch { ok = false; }
      }
    }
    clearTimeout(timer);
    if (ok) {
      delay = 2000;
      if (failing) { failing = false; if (emw.setSaveState) emw.setSaveState('Saved'); if (emw.toast) emw.toast('Your changes are saved now'); }
    } else {
      if (emw.setSaveState) emw.setSaveState('Not saved');
      if (!failing && emw.toast) emw.toast('Could not save your latest changes. Trying again.', { ms: 8000, action: { label: 'Retry', run: () => outbox.drain() } });
      failing = true;
      timer = setTimeout(() => outbox.drain(), delay);
      if (timer && timer.unref) timer.unref();
      delay = Math.min(delay * 2, 30000);
    }
    return ok;
  }

  const outbox = {
    // A later put for the same key replaces the earlier one.
    put(key, run, value) { entries.set(key, { run, value }); },
    drop(key) { entries.delete(key); },
    // The text waiting to be written under this key, or undefined.
    peek(key) { const e = entries.get(key); return e ? e.value : undefined; },
    get size() { return entries.size; },
    // Resolves true when nothing is left unsaved. One pass runs at a time.
    drain() { const run = chain.then(attempt); chain = run.catch(() => false); return run; },
    clear() { entries.clear(); clearTimeout(timer); failing = false; delay = 2000; }
  };
  emw.outbox = outbox;
})();
