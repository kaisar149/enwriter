'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('./files');

const proof = {
  render(text) {
    const safe = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return '<!doctype html><meta charset="utf-8"><title>Manuscript proof</title>' +
      '<style>main{white-space:pre-wrap;overflow-wrap:anywhere;max-width:65ch;margin:3em auto;font:18px/1.6 Georgia,serif}</style>' +
      '<main>' + safe + '</main>';
  },
  validate(bytes, text) {
    return !!text.trim() && bytes.toString('utf8') === proof.render(text);
  }
};

async function saveExport(file, input, exporter, signal) {
  signal.throwIfAborted();
  const output = await exporter.render(input);
  signal.throwIfAborted();
  await writeAtomic(file, output, async bytes => {
    if (!await exporter.validate(bytes, input)) throw Error('Invalid manuscript output');
    signal.throwIfAborted();
  });
}

function registerExport(handle, dialog, shell, requireOpen) {
  let job;
  handle('compile:cancel', () => { job?.abort(); });
  handle('compile:proof', (id, text) => save(id, text, proof, 'html', 'Manuscript proof', 'HTML text proof'));
  handle('compile:docx', (id, model) => save(id, model, require('./docx'), 'docx', 'Manuscript', 'Word document'));
  async function save(bookId, input, exporter, ext, name, label) {
    const book = requireOpen();
    if (job || book.key !== bookId || (exporter === proof && !input.trim())) throw Error('Cannot export this selection');
    job = new AbortController();
    const { signal } = job;
    try {
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save ' + label, defaultPath: name + '.' + ext,
        filters: [{ name: label, extensions: [ext] }],
        properties: ['showOverwriteConfirmation']
      });
      if (canceled || !filePath) return false;
      const file = filePath.toLowerCase().endsWith('.' + ext) ? filePath : filePath + '.' + ext;
      const parent = await fs.realpath(path.dirname(file));
      if (parent.split(path.sep).some(part => /\.mwt$/i.test(part))) throw Error('Choose a destination outside a book');
      const existing = await fs.lstat(file).catch(err => {
        if (err.code !== 'ENOENT') throw err;
      });
      if (existing && !existing.isFile()) throw Error('Invalid destination');
      // Native dialogs confirm existing paths. Also cover an extension added here.
      if (existing && file !== filePath) {
        const answer = await dialog.showMessageBox({ message: 'Replace ' + file + '?',
          buttons: ['Cancel', 'Replace'], cancelId: 0, defaultId: 0 });
        if (answer.response !== 1) return false;
      }
      if (requireOpen() !== book) return false;
      await saveExport(file, input, exporter, signal);
      shell.showItemInFolder(file);
      return true;
    } catch (err) {
      if (signal.aborted) return false;
      throw err;
    } finally { job = null; }
  }
}
module.exports = { registerExport, saveExport, proof };
