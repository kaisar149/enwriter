'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { checked, copyTree, readFlags } = require('./book-paths');
const { inspectJson } = require('./files');
const { validateBook, FORMAT_VERSION } = require('./book-schema');

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const DEFAULTS = { enabled: true, minutes: 15, keep: 10 };
const validOptions = (v) => v && typeof v.enabled === 'boolean' &&
  Number.isInteger(v.minutes) && v.minutes >= 1 && v.minutes <= 1440 &&
  Number.isInteger(v.keep) && v.keep >= 1 && v.keep <= 100;
const hash = (s) => createHash('sha256').update(s).digest('hex');
const damaged = () => new Error('Backup verification failed. The original book was left untouched.');

// Include names, empty directories and the bytes of every file, including history and snapshots.
// Never use paths provided by a manifest to read or write a file.
async function inventory(root) {
  const digest = createHash('sha256');
  let files = 0, bytes = 0;
  async function walk(folder, prefix) {
    const names = (await fs.readdir(folder)).sort();
    for (const name of names) {
      if (name === '.restore' || name.endsWith('.tmp') || name.startsWith('.tmp-')) {
        throw new Error('A save or restore is still in progress. Retry the backup when it finishes.');
      }
      const file = await checked(folder, name);
      const stat = await fs.lstat(file);
      const rel = prefix + name;
      if (stat.isDirectory()) {
        digest.update(JSON.stringify([rel, 'dir']));
        await walk(file, rel + '/');
      } else {
        const content = createHash('sha256');
        for await (const chunk of createReadStream(file, { flags: readFlags })) content.update(chunk);
        digest.update(JSON.stringify([rel, stat.size, content.digest('hex')]));
        files++;
        bytes += stat.size;
      }
    }
  }
  await walk(await checked(root), '');
  return { digest: digest.digest('hex'), files, bytes };
}

async function details(dir, bookId) {
  const index = (await inspectJson(await checked(dir, 'book.json'))).data;
  validateBook(index);
  const info = (await inspectJson(await checked(dir, 'Meta', 'info.json'))).data ||
    (await inspectJson(await checked(dir, 'Meta', 'info.json.bak'))).data;
  if (!info || info.bookId !== bookId || info.formatVersion > FORMAT_VERSION) throw damaged();
  const scenes = index.chapters.flatMap((c) => c.scenes || []);
  return { title: index.title || 'Untitled Novel', chapters: index.chapters.length,
    scenes: scenes.length, words: [...index.chapters, ...scenes].reduce((n, c) => n + (c.words || 0), 0) };
}

function overlaps(a, b) {
  const within = (x, y) => {
    const rel = path.relative(x, y);
    return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..';
  };
  return within(a, b) || within(b, a);
}

function create({ userData, libraryRoot, shell, dialog, writeAtomic, visibility, publish, warn }) {
  const config = path.join(userData, 'backup-settings.json');
  const local = path.join(userData, 'Backups');
  let chain = Promise.resolve();
  let lastError = '';
  function serial(fn) {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  }
  async function settings() {
    const r = await inspectJson(config);
    if (r.status === 'missing') return { ...DEFAULTS, folder: local, owned: {} };
    const v = r.data;
    if (!validOptions(v) || typeof v.folder !== 'string' || !path.isAbsolute(v.folder) ||
        !v.owned || typeof v.owned !== 'object' || Array.isArray(v.owned)) throw new Error('Backup settings cannot be read.');
    return v;
  }
  const persist = (s) => writeAtomic(config, JSON.stringify(s, null, 2));
  async function destination(folder, create = false) {
    const parent = path.dirname(folder);
    if (create) await fs.mkdir(folder).catch((e) => { if (e.code !== 'EEXIST') throw e; });
    await checked(parent, path.basename(folder));
    const real = await fs.realpath(folder);
    const library = await fs.realpath(await libraryRoot());
    if (overlaps(real, library) || real.split(path.sep).some((n) => n.toLowerCase().endsWith('.mwt'))) {
      throw new Error('Choose a backup folder outside the library and all book packages.');
    }
    if (!(await fs.stat(real)).isDirectory()) throw new Error('The backup folder is unavailable.');
    return real;
  }
  async function rootFor(s) {
    try { return await destination(s.folder, s.folder === local); }
    catch (err) {
      if (err.code === 'ENOENT') throw new Error('The backup folder is unavailable. Reconnect the drive or choose another folder.');
      throw err;
    }
  }
  async function manifest(root, id) {
    if (!UUID.test(id)) throw damaged();
    const file = await checked(root, id, 'manifest.json');
    const { data: m, text } = await inspectJson(file);
    if (!m || m.version !== 1 || m.id !== id || typeof m.bookId !== 'string' || !/^[\w-]+$/.test(m.bookId) ||
        !Number.isSafeInteger(m.created) || typeof m.title !== 'string' || typeof m.private !== 'boolean' ||
        typeof m.reason !== 'string' || !/^[a-f0-9]{64}$/.test(m.digest)) throw damaged();
    return { ...m, stamp: hash(text) };
  }
  async function entries(root, onInvalid = () => {}) {
    const result = [];
    for (const name of await fs.readdir(root)) {
      if (!UUID.test(name)) continue;
      try { result.push(await manifest(root, name)); } catch { onInvalid(name); }
    }
    return result.sort((a, b) => b.created - a.created);
  }
  async function verify(root, m) {
    const source = await checked(root, m.id, 'book.mwt');
    if ((await fs.readdir(path.dirname(source))).length !== 2) throw damaged();
    const actual = await inventory(source);
    if (actual.digest !== m.digest || actual.bytes !== m.bytes || actual.files !== m.files) throw damaged();
    const summary = await details(source, m.bookId);
    if (Object.keys(summary).some((k) => summary[k] !== m[k])) throw damaged();
    return source;
  }
  async function prune(s, root, bookId, newest) {
    let good = 0;
    const copies = (await entries(root)).filter((m) => m.bookId === bookId && s.owned[m.id] === m.stamp);
    if (copies.length <= s.keep) return;
    copies.sort((a, b) => Number(b.id === newest) - Number(a.id === newest));
    for (const m of copies) {
      try { await verify(root, m); } catch { continue; }
      if (++good <= s.keep) continue;
      // Only trash a verified copy this installation published. Leave other entries untouched.
      await shell.trashItem(path.join(root, m.id));
      delete s.owned[m.id];
    }
  }
  async function save(book, reason) {
    const s = await settings();
    if (reason !== 'manual' && !s.enabled) return null;
    const root = await rootFor(s);
    const summary = await details(book.dir, book.id);
    const before = await inventory(book.dir);
    const state = (await visibility())(book.id);
    const previous = (await entries(root)).find((m) => m.bookId === book.id && s.owned[m.id] === m.stamp);
    if (previous?.digest === before.digest && state.private === previous.private && reason !== 'manual') {
      try { await verify(root, previous); lastError = ''; return previous; } catch { /* replace a damaged copy */ }
    }
    const id = randomUUID();
    const stage = path.join(root, '.pending-' + id);
    const copy = path.join(stage, 'book.mwt');
    await fs.mkdir(stage);
    try {
      await copyTree(book.dir, copy);
      if ((await inventory(copy)).digest !== before.digest || (await inventory(book.dir)).digest !== before.digest) {
        throw new Error('The book changed during backup. Try again after saving.');
      }
      const m = { version: 1, id, bookId: book.id, private: state.private, created: Date.now(), reason, ...summary, ...before };
      const text = JSON.stringify(m, null, 2);
      await writeAtomic(path.join(stage, 'manifest.json'), text);
      await fs.rename(stage, path.join(root, id));
      lastError = '';
      s.owned[id] = hash(text);
      await persist(s);
      await prune(s, root, book.id, id);
      await persist(s);
      return m;
    } catch (err) {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }
  function access(s, m, visible) {
    if (s.owned[m.id] && s.owned[m.id] !== m.stamp) throw damaged();
    const state = visible(m.bookId);
    const hidden = state.private || m.private || !!s.privateBooks?.includes(m.bookId);
    if (state.locked || (hidden && state.shelfLocked)) throw new Error('Unlock the private shelf first.');
    return { private: hidden };
  }
  async function inspect(id, restore) {
    const s = await settings();
    const root = await rootFor(s);
    const m = await manifest(root, id);
    const state = access(s, m, await visibility());
    const source = await verify(root, m);
    if (restore) return publish(source, m, state.private);
    return { title: m.title, chapters: m.chapters, scenes: m.scenes, words: m.words, files: m.files, bytes: m.bytes };
  }
  return {
    // Earlier copies can predate a move to the private shelf. Remember that
    // association even when the live package is later removed from the library.
    protect: (ids) => serial(async () => {
      const s = await settings();
      s.privateBooks = [...new Set([...(s.privateBooks || []), ...ids])];
      await persist(s);
    }),
    save: (book, reason) => serial(() => save(book, reason)),
    automatic: (book, reason) => serial(async () => {
      try { return await save(book, reason); }
      catch (err) {
        const message = 'Automatic backup failed. ' + err.message;
        if (lastError !== message) warn(message);
        lastError = message;
        return null;
      }
    }),
    settings,
    idle: () => chain,
    async checkLibrary(folder) {
      const s = await settings();
      const backup = await fs.realpath(s.folder).catch(() => s.folder);
      if (overlaps(await fs.realpath(folder), backup)) throw new Error('The library and backup folders must be separate.');
    },
    register(h) {
      h('backup:status', () => serial(async () => {
        const s = await settings();
        const result = { enabled: s.enabled, minutes: s.minutes, keep: s.keep, folder: s.folder, local: s.folder === local, error: lastError, items: [] };
        try {
          const root = await rootFor(s);
          const visible = await visibility();
          const bad = (id) => { if (s.owned[id]) result.error ||= 'A backup record is damaged. Its folder has been preserved.'; };
          for (const m of await entries(root, bad)) {
            if (s.owned[m.id] && s.owned[m.id] !== m.stamp) { bad(m.id); continue; }
            try { access(s, m, visible); } catch { continue; }
            result.items.push({ id: m.id, title: m.title, created: m.created, reason: m.reason, bytes: m.bytes });
          }
        } catch (err) { result.error = err.message; }
        return result;
      }));
      h('backup:configure', (opts) => serial(async () => {
        if (!validOptions(opts)) throw new Error('Invalid backup settings');
        const { enabled, keep, minutes } = opts;
        await persist({ ...await settings(), enabled, keep, minutes });
        return true;
      }));
      h('backup:choose', () => serial(async () => {
        const pick = await dialog.showOpenDialog({ title: 'Choose where to keep enWriter backups', properties: ['openDirectory', 'createDirectory'] });
        if (pick.canceled || !pick.filePaths[0]) return false;
        const parent = await fs.realpath(pick.filePaths[0]);
        const folder = path.basename(parent) === 'enWriter Backups' || parent === local ? parent : path.join(parent, 'enWriter Backups');
        if (overlaps(folder, await fs.realpath(await libraryRoot())) || parent.split(path.sep).some((n) => n.toLowerCase().endsWith('.mwt'))) throw new Error('Choose a location outside your library.');
        await destination(folder, true);
        await persist({ ...await settings(), folder });
        lastError = '';
        return true;
      }));
      h('backup:local', () => serial(async () => {
        await destination(local, true);
        await persist({ ...await settings(), folder: local });
        lastError = '';
        return true;
      }));
      h('backup:verify', (id) => serial(() => inspect(id, false)));
      h('backup:restore', (id) => serial(() => inspect(id, true)));
    }
  };
}
module.exports = { create, inventory, validOptions };
