'use strict';
(() => {
  const emw = window.emw;
  const api = window.api;
  emw.priv.onChange((unlocked) => {
    if (unlocked) return;
    const panel = document.querySelector('#settings-dialog .backup-settings');
    if (panel) {
      panel.closest('dialog').close();
      panel.remove();
    }
  });
  const { el, row } = emw.settings.ui;
  const reason = { manual: 'Manual', session: 'End of session', scheduled: 'Scheduled',
    'before-restore': 'Before restore', 'before-edit': 'Before bulk edit',
    'before-upgrade': 'Before upgrade', 'before-delete': 'Before deletion' };
  const button = (text) => {
    const b = el('button', null, text);
    b.type = 'button';
    return b;
  };
  const number = (name, max, value) => {
    const n = el('input');
    n.type = 'number';
    n.min = 1;
    n.max = max;
    n.required = true;
    n.value = value;
    n.setAttribute('aria-label', name);
    return n;
  };
  api.onBackupWarning((message) => emw.toast(message, { ms: 10000, action: {
    label: 'Backups', run: () => emw.settings.open('backups')
  } }));

  emw.settings.addSection({
    id: 'backups', label: 'Backups',
    render(pane) {
      const box = el('div', 'st-libbox backup-settings');
      const status = el('p', 'st-hint', 'Looking for backups…');
      status.setAttribute('role', 'status');
      const controls = el('div');
      const list = el('div');
      box.append(controls, status, list);
      pane.append(el('h2', null, 'Backups'), box);

      const run = async (message, action) => {
        if (box.inert) return;
        box.inert = true;
        status.textContent = message;
        try { status.textContent = await action() || ''; }
        catch (err) {
          status.textContent = String(err.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
          emw.toast(status.textContent, { ms: 8000 });
        } finally { box.inert = false; }
      };

      function drawList(items) {
        list.replaceChildren(el('h3', null, 'Recover a book'));
        list.append(el('p', 'st-hint', 'Verify a backup to preview it. Recovery creates a separate book in this library and leaves the original alone.'));
        if (!items.length) list.append(el('p', 'st-hint', 'No available copies in this folder.'));
        for (const item of items) {
          const card = el('div', 'backup-item');
          const date = new Date(item.created).toLocaleString();
          const label = el('strong', null, item.title);
          const info = el('span', 'st-hint', date + ' · ' + (reason[item.reason] || 'Backup') + ' · ' + (item.bytes / 1048576).toFixed(2) + ' MB');
          const verify = button('Verify and preview');
          const preview = el('div', 'st-libbox');
          verify.onclick = () => run('Verifying files…', async () => {
            preview.replaceChildren();
            const summary = await api.backupVerify(item.id);
            const restore = button('Restore as a new book');
            preview.append(el('span', 'st-hint', 'Verified · ' + summary.files + ' files · ' +
              summary.chapters + ' chapters · ' + summary.scenes + ' scenes · ' + summary.words.toLocaleString() + ' words'), restore);
            restore.onclick = () => run('Verifying and restoring…', async () => {
              await emw.home.settle();
              const copy = await api.backupRestore(item.id);
              await emw.home.refresh();
              const text = 'Restored “' + copy.title + '”. Find the copy on Home.';
              preview.replaceChildren(el('span', 'st-hint', text));
              return text;
            });
            return 'Backup verified.';
          });
          card.append(label, info, verify, preview);
          list.append(card);
        }
      }

      async function load(message) {
        const data = await api.backupStatus();
        const enabled = el('input');
        enabled.type = 'checkbox';
        enabled.checked = data.enabled;
        const check = el('label', 'st-inline');
        check.append(enabled, 'Automatic backups');
        const minutes = number('Minutes between backups', 1440, data.minutes);
        const keep = number('Backups per book', 100, data.keep);
        const fields = el('div', 'st-inline');
        fields.append('Every', minutes, 'minutes · Keep', keep, 'per book');
        const apply = button('Apply');
        fields.append(apply);
        apply.onclick = () => {
          if (!minutes.reportValidity() || !keep.reportValidity()) return;
          run('Saving…', async () => {
            await api.backupConfigure({ enabled: enabled.checked, minutes: minutes.valueAsNumber, keep: keep.valueAsNumber });
            return load('Backup preferences saved.');
          });
        };
        const choose = button('Choose folder…');
        choose.onclick = () => run('Choosing a location…', async () => {
          if (await api.backupChoose()) return load('Location changed. Earlier backups remain in their original folder.');
        });
        const now = button('Back up open book');
        now.disabled = !emw.book.id;
        now.onclick = () => run('Saving and verifying…', async () => {
          if (!(await emw.book.flushPending())) throw Error('Save your changes before creating a backup.');
          await api.backupCreate();
          return load('Backup saved and verified.');
        });
        const refresh = button('Refresh');
        refresh.onclick = () => run('Checking…', () => load());
        const actions = el('div', 'st-inline');
        actions.append(choose, now, refresh);
        if (!data.local) {
          const local = button('Use default folder');
          local.onclick = () => run('Changing location…', async () => {
            await api.backupLocal();
            return load('The default folder is active. Earlier backups remain in their original folder.');
          });
          actions.append(local);
        }
        const location = el('div', 'st-libbox');
        location.append(el('p', 'st-libpath', data.folder), actions);
        controls.replaceChildren(check, row('Schedule and retention', fields,
          'Changed books are also backed up at session end. Older verified copies move to the trash after the next backup.'),
          row('Backup folder', location, 'Choose a separate drive for protection against disk failure. Copies include writing history and snapshots. Private books remain readable on disk.'));
        drawList(data.items);
        return data.error || message;
      }
      run('Checking backups…', () => load());
    }
  });
})();
