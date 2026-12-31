'use strict';
// Closing the window must never silently drop text. The renderer is asked to save and answers
// { ok }. If it fails, or says nothing for `timeout` ms, the person chooses what happens.
function guardClose({ win, ipcMain, dialog, timeout = 3000, beforeExit = async () => {} }) {
  let allowed = false;
  let waiting = null;   // resolves the current save request

  const onReply = (e, ok) => { if (e.sender === win.webContents && waiting) waiting(ok === true ? 'saved' : 'failed'); };
  ipcMain.on('close-ready', onReply);
  win.on('closed', () => ipcMain.removeListener('close-ready', onReply));

  const askToSave = () => new Promise((resolve) => {
    const timer = setTimeout(() => waiting && waiting('slow'), timeout);
    waiting = (r) => { clearTimeout(timer); waiting = null; resolve(r); };
    try { win.webContents.send('before-close'); } catch { waiting('failed'); }
  });

  let busy = false;
  async function close() {
    if (busy) return;
    busy = true;
    try {
      for (;;) {
        const result = await askToSave();
        if (result !== 'saved') {
          const { response } = await dialog.showMessageBox(win, {
            type: 'warning',
            buttons: ['Retry', 'Keep open', 'Quit and lose changes'],
            defaultId: 0, cancelId: 1, noLink: true,
            title: 'enWriter',
            message: result === 'slow' ? 'Saving is taking longer than expected.' : 'Your latest changes could not be saved.',
            detail: 'If you quit now, anything not yet saved will be lost.'
          });
          if (response === 0) continue;
          if (response !== 2) return;
        }
        // The renderer reply timeout must not cut off a verified copy on a slower drive.
        await Promise.resolve(beforeExit()).catch(() => {});
        allowed = true;
        if (!win.isDestroyed()) win.close();
        return;
      }
    } finally { busy = false; }
  }

  win.on('close', (e) => {
    if (allowed) return;
    e.preventDefault();
    close();
  });
}
module.exports = { guardClose };
