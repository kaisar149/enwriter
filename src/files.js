'use strict';
// Crash-safe file writing and careful JSON reading (main process only).
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomBytes } = require('node:crypto');

const queues = new Map();   // resolved path -> tail of that file's write queue
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function renameWithRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return await fs.rename(from, to); } catch (err) {
      // Windows: a virus scanner or indexer can hold the target for a moment.
      if (i >= 6 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await sleep(20 * 2 ** i);
    }
  }
}

async function writeNow(file, data, validate) {
  const tmp = `${file}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  try {
    const h = await fs.open(tmp, 'wx');
    try {
      await h.writeFile(data, typeof data === 'string' ? 'utf8' : undefined);
      await h.sync();
    } finally { await h.close(); }
    if (validate) await validate(await fs.readFile(tmp));
    await renameWithRetry(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  // Make the rename itself durable. Windows cannot open a folder for this.
  if (process.platform !== 'win32') {
    try { const d = await fs.open(path.dirname(file), 'r'); try { await d.sync(); } finally { await d.close(); } } catch { /* not supported here */ }
  }
}

// Writes to one file run one after another, in the order they were asked for.
function writeAtomic(file, data, validate) {
  const key = path.resolve(file);
  const run = (queues.get(key) || Promise.resolve()).catch(() => {}).then(() => writeNow(file, data, validate));
  queues.set(key, run);
  const done = () => { if (queues.get(key) === run) queues.delete(key); };
  run.then(done, done);
  return run;
}

// status: 'ok' | 'missing' | 'damaged' (not a JSON object) | 'unreadable' (it is there but cannot be read)
function classify(text) {
  try {
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data)) return { status: 'ok', data, text };
  } catch { /* damaged */ }
  return { status: 'damaged', data: null, text };
}
const failed = (err) => ({ status: err.code === 'ENOENT' ? 'missing' : 'unreadable', data: null, error: err.code });
async function inspectJson(file) {
  try { return classify(await fs.readFile(file, 'utf8')); } catch (err) { return failed(err); }
}
function inspectJsonSync(file) {
  try { return classify(require('node:fs').readFileSync(file, 'utf8')); } catch (err) { return failed(err); }
}

// Keeps a bad file for the person to look at. move: true renames it out of the way.
async function setAside(file, { move = false } = {}) {
  const to = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  if (move) await fs.rename(file, to); else await fs.copyFile(file, to);
  return to;
}

module.exports = { writeAtomic, inspectJson, inspectJsonSync, setAside };
