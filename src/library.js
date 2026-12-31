'use strict';
// Library and .mwt package storage (main process only).
//
//   <library>/library.json            { formatVersion, migrated, shelves[], bookMeta{} }
//   <library>/<Title>.mwt/book.json   today's index.json
//   <library>/<Title>.mwt/Files/      <id>.html, thumb-<id>, darling-<id>
//   <library>/<Title>.mwt/Meta/       info.json, optional cover.webp
//
// The renderer only ever sees book ids. Folder names and absolute paths stay in here, so a
// compromised renderer cannot point us at an arbitrary location.

const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { checked, checkedSync, checkTree, copyTree, unsafe, readFlags } = require('./book-paths');
const snapshotsModule = require('./snapshots');
const backupModule = require('./backups');
const privateShelfModule = require('./private-shelf');
const { inspectJson, inspectJsonSync, setAside } = require('./files');
const historyModule = require('./history');
const plottr = require('./plottr');
const { bodyFor, picture, MAX_BODY } = require('./content');
const { buildReport } = require('./history-report');
const { textOfHtml } = require('./renderer/history/text');

const { FORMAT_VERSION, SCHEMA, validateBook, encodeBook, upgradeBook } = require('./book-schema');
const ID_RE = /^[\w-]+$/;
const EXT = '.mwt';

// Part 7c: spell check languages, as data so more can be added later. The renderer mirrors this list
// (emw.SPELL_LANGUAGES in settings.js); main is the one that checks it.
const SPELL_LANGUAGES = [
  { id: 'en-US', label: 'US English', short: 'US' },
  { id: 'en-GB', label: 'UK English', short: 'UK' }
];
const SPELL_IDS = SPELL_LANGUAGES.map((l) => l.id);

// Custom dictionary words: letters (any script, so accented names work), marks, apostrophes and
// hyphens. A curly apostrophe is stored straight, because smart quotes turn ' into ’ while typing
// and the checker treats both as the same letter.
const MAX_WORDS = 5000;
const MAX_WORD_LENGTH = 60;
const WORD_RE = /^[\p{L}\p{M}'-]+$/u;
const HAS_LETTER = /\p{L}/u;

// Returns a clean list from anything: drops what is not a valid word, de-duplicates ignoring case
// (first spelling wins), keeps the order and stops at the cap. Never throws.
function sanitiseWords(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  const seen = new Set();
  for (const raw of list) {
    if (out.length >= MAX_WORDS) break;
    if (typeof raw !== 'string') continue;
    const w = raw.trim().replace(/\u2019/g, "'");
    if (w.length < 1 || w.length > MAX_WORD_LENGTH || !WORD_RE.test(w) || !HAS_LETTER.test(w)) continue;
    const key = w.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  return out;
}

function create({ app, dialog, shell, writeAtomic, onBackupWarning = () => {}, packageQueue }) {
  // ---- settings.json -------------------------------------------------------------------------
  // Lives in userData, never in the library: the library's own location is a setting.
  // DEFAULTS is mirrored in renderer/settings.js; saved values are merged over it, so a setting
  // added in a later version appears automatically for people with an older file.
  const DEFAULTS = {
    libraryPath: null,
    lastBookId: null,
    penName: '',
    theme: 'dark',        // 'dark' | 'light' | 'system'
    accent: '#e8caa4',
    uiScale: 100,         // percent
    reduceMotion: null,   // null = follow the OS
    // Writing (part 5d)
    pageWidth: 'medium',  // 'narrow' | 'medium' | 'wide'
    writingFont: '',      // '' = the app's serif; applies to new text only
    writingSize: 18,
    writingSpacing: 1.75,
    smartQuotes: true,
    quoteStyle: 'en',     // 'en' | 'fr' | 'de'
    autoEllipsis: true,
    smartBrackets: true,
    autoHighlight: false,
    typewriter: false,
    hideNotePictures: false,   // v0.8.5: pictures in notes and story pages show as their names
    autosaveDelay: 600,   // ms
    // Bottom bar (part 5d). Ids not listed in `order` are appended by the renderer, so tabs
    // added in a later version show up on their own.
    tabs: { order: ['home', 'places', 'characters', 'timeline', 'manuscript', 'darlings', 'notes', 'tags', 'graph', 'history'], hidden: [] },
    statsSide: 'right',   // 'left' | 'right'
    goalWeekStart: 'mon', // v0.8.2: 'mon' | 'sun'; which day the weekly writing goal starts on
    // Part 7a: only the writer's keyboard changes, { actionId: [bindings] }. An empty list means unbound.
    shortcuts: {},
    // Part 7b: off until the writer turns it on (ribbon button, F7). Applied to the whole session by main.js.
    spellcheck: false,
    // Part 7c: the default language (a book may override it in book.json) and the shared custom dictionary.
    spellLanguage: 'en-US',
    customWords: []
  };

  const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
  let settings = null;
  // Part 7h: the private shelf's password hash. It lives in settings.json but is kept out of
  // `settings` and DEFAULTS, so settings:get, settings:get-sync and settings:set can never read or
  // write it. Only private-shelf.js (through saveSecret below) changes it.
  let secret = null;
  const serialise = (s) => JSON.stringify(secret ? { ...s, privateShelf: secret } : (lost ? { ...s, privateLost: true } : s), null, 2);
  // The folder the user last picked in the native dialog. settings:set only accepts a
  // libraryPath equal to this, so the renderer can never invent a path.
  let pickedFolder = null;

  // Same grammar as KEY_RE in renderer/shortcuts.js: modifiers in the order Ctrl+Alt+Shift, then one key.
  const KEY_RE = /^(Ctrl\+)?(MacCtrl\+)?(Alt\+)?(Shift\+)?(?:[A-Z0-9]|[,./;'[\]\\=`-]|Enter|Tab|Space|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|Escape|F(?:[1-9]|1[0-2]))$/;

  const SETTING_RULES = {
    libraryPath: (v) => v === null || (typeof v === 'string' && v === pickedFolder),
    lastBookId: (v) => v === null || (typeof v === 'string' && ID_RE.test(v)),
    penName: (v) => typeof v === 'string' && v.length <= 100,
    theme: (v) => ['dark', 'light', 'system'].includes(v),
    accent: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v),
    uiScale: (v) => [90, 100, 110, 125].includes(v),
    reduceMotion: (v) => v === null || typeof v === 'boolean',
    pageWidth: (v) => ['narrow', 'medium', 'wide'].includes(v),
    writingFont: (v) => typeof v === 'string' && v.length <= 100,
    writingSize: (v) => Number.isInteger(v) && v >= 8 && v <= 96,
    writingSpacing: (v) => [1, 1.15, 1.5, 1.75, 2, 2.5].includes(v),
    smartQuotes: (v) => typeof v === 'boolean',
    quoteStyle: (v) => ['en', 'fr', 'de'].includes(v),
    autoEllipsis: (v) => typeof v === 'boolean',
    smartBrackets: (v) => typeof v === 'boolean',
    autoHighlight: (v) => typeof v === 'boolean',
    typewriter: (v) => typeof v === 'boolean',
    hideNotePictures: (v) => typeof v === 'boolean',
    autosaveDelay: (v) => Number.isInteger(v) && v >= 200 && v <= 2000,
    // Only the shape is checked here; the renderer decides which ids it knows. Short plain
    // ids keep a hand-edited file from smuggling anything odd into the DOM.
    tabs: (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
      const ids = (a) => Array.isArray(a) && a.length <= 40 && a.every((x) => typeof x === 'string' && /^[a-z][a-z-]{0,30}$/.test(x));
      return ids(v.order) && ids(v.hidden);
    },
    statsSide: (v) => v === 'left' || v === 'right',
    goalWeekStart: (v) => v === 'mon' || v === 'sun',
    spellcheck: (v) => typeof v === 'boolean',
    spellLanguage: (v) => SPELL_IDS.includes(v),
    // Checked after SANITISERS has cleaned the list, so this only fails for something that is not a list.
    customWords: (v) => Array.isArray(v) && v.length <= MAX_WORDS && sanitiseWords(v).length === v.length,
    // Shape only; the renderer decides which action ids it knows (unknown ones are kept for later versions).
    shortcuts: (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
      const ids = Object.keys(v);
      return ids.length <= 300 && ids.every((id) => id !== '__proto__' && /^[\w.-]{1,60}$/.test(id) && Array.isArray(v[id]) &&
        v[id].length <= 10 && v[id].every((b) => typeof b === 'string' && b.length <= 40 && KEY_RE.test(b)));
    }
  };

  // Values that are cleaned rather than rejected: a hand-edited list keeps its good entries.
  const SANITISERS = { customWords: sanitiseWords };
  const cleaned = (key, v) => (SANITISERS[key] && Array.isArray(v) ? SANITISERS[key](v) : v);

  // Keep only known keys whose values pass validation; anything else falls back to the default.
  // A hand-edited or corrupt file therefore can never put a bad value into the app.
  function merged(saved) {
    const out = { ...DEFAULTS };
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const k of Object.keys(DEFAULTS)) {
        const v = k in saved ? cleaned(k, saved[k]) : undefined;
        if (k in saved && k !== 'libraryPath' && SETTING_RULES[k](v)) out[k] = v;
      }
      // libraryPath is validated against the dialog pick only when *set*; a stored path is trusted.
      if (typeof saved.libraryPath === 'string' && path.isAbsolute(saved.libraryPath)) out.libraryPath = saved.libraryPath;
    }
    return out;
  }

  // settings.json has a last-good copy beside it (.bak). When neither can be read, we cannot know
  // whether there was a private shelf password, so `lost` keeps hidden books hidden until the
  // person resets it (it is saved, so it survives the next write).
  let lost = false;
  let settingsState = 'ok';        // 'ok' | 'unreadable' (never written)
  let settingsDamaged = false;     // the main file must be set aside before it is replaced
  const notices = [];
  const bakOf = (file) => file + '.bak';

  function loadSettingsSync() {
    if (settings) return settings;
    const main = inspectJsonSync(settingsFile());
    let saved = main.data;
    if (main.status !== 'ok') {
      const bak = inspectJsonSync(bakOf(settingsFile()));
      saved = bak.data;
      settingsState = main.status === 'unreadable' ? 'unreadable' : 'ok';
      settingsDamaged = main.status === 'damaged';
      if (saved) notices.push('Your settings file could not be read, so the last good copy is being used.');
      else if (main.status !== 'missing' || bak.status !== 'missing') {
        lost = true;
        notices.push('Your settings file could not be read. Default settings are in use; if you had moved your library, choose its folder again in Settings.');
      }
    }
    settings = merged(saved);
    secret = saved && privateShelfModule.validSecret(saved.privateShelf) ? saved.privateShelf : null;
    if (saved && saved.privateLost === true && !secret) lost = true;
    return settings;
  }
  const loadSettings = async () => loadSettingsSync();

  async function persist(text) {
    if (settingsState === 'unreadable') throw new Error('The settings file cannot be read, so it was not changed.');
    if (settingsDamaged) {
      if ((await inspectJson(settingsFile())).status === 'damaged') await setAside(settingsFile());
      settingsDamaged = false;
    }
    await writeAtomic(settingsFile(), text);
    await writeAtomic(bakOf(settingsFile()), text);
  }

  // One write at a time, so the file and its copy stay in step.
  let writeChain = Promise.resolve();
  const changeListeners = [];

  function setSetting(key, value) {
    // privateShelf is not in DEFAULTS on purpose: the renderer can never write the password hash.
    if (typeof key !== 'string' || key === 'privateShelf' || !Object.prototype.hasOwnProperty.call(DEFAULTS, key)) return Promise.reject(new Error('Unknown setting'));
    value = cleaned(key, value);
    if (!SETTING_RULES[key](value)) return Promise.reject(new Error('Invalid value for ' + key));
    const s = loadSettingsSync();
    s[key] = value;
    const snapshot = serialise(s);
    writeChain = writeChain.catch(() => {}).then(() => persist(snapshot));
    // Tell main right away (not after the disk write) so e.g. the native theme switches instantly.
    for (const cb of changeListeners) { try { cb(key, value); } catch { /* a listener must not break saving */ } }
    return writeChain.then(() => exposed(s));
  }

  // The password hash changes through here only.
  function saveSecret(next) {
    const s = loadSettingsSync();
    secret = next;
    const snapshot = serialise(s);
    writeChain = writeChain.catch(() => {}).then(() => persist(snapshot));
    return writeChain;
  }
  const ps = privateShelfModule.create({ getSecret: () => { loadSettingsSync(); return secret; }, saveSecret });

  // What the renderer may see of the settings: a last-opened book that is hidden counts as unset
  // while the shelf is locked, so nothing (Home's Continue card, a fallback open) can name it.
  function libraryRootSync() {
    const s = loadSettingsSync();
    return (typeof s.libraryPath === 'string' && path.isAbsolute(s.libraryPath)) ? s.libraryPath : path.join(app.getPath('documents'), 'enWriter');
  }
  function hiddenLockedSync(id) {
    if (typeof id !== 'string' || ps.isUnlocked() || !(secret || lost)) return false;
    const root = libraryRootSync();
    try {
      checkedSync(root, 'library.json');
      checkedSync(root, 'library.json.bak');
    } catch { return true; }
    const file = libFile(root);
    const main = inspectJsonSync(file);
    const raw = main.data || inspectJsonSync(bakOf(file)).data;
    if (!raw) return main.status !== 'missing';   // cannot tell: hide it
    return !!(raw.privateShelf && Array.isArray(raw.privateShelf.books) && raw.privateShelf.books.includes(id));
  }
  function exposed(s) {
    const out = { ...s };
    if (hiddenLockedSync(out.lastBookId)) out.lastBookId = null;
    return out;
  }

  // ---- library location -------------------------------------------------------------------
  async function libraryRoot() {
    const s = await loadSettings();
    const dir = (typeof s.libraryPath === 'string' && path.isAbsolute(s.libraryPath))
      ? s.libraryPath
      : path.join(app.getPath('documents'), 'enWriter');
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  const libFile = (root) => path.join(root, 'library.json');

  // True only if `child` resolves strictly inside `root`.
  function inside(root, child) {
    const rel = path.relative(path.resolve(root), path.resolve(child));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  // ---- the private shelf's list of hidden books (part 7h) --------------------------------------
  function cleanPrivate(p) {
    const books = p && Array.isArray(p.books) ? [...new Set(p.books.filter((id) => typeof id === 'string' && ID_RE.test(id)))] : [];
    const name = p && typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 100) : 'Private';
    return { name, books };
  }
  const hiddenIn = (lib) => new Set(lib.privateShelf ? lib.privateShelf.books : []);
  // A book the renderer must not see or touch right now.
  const isHiddenNow = (lib, id) => lib.hideAll || (!ps.isUnlocked() && hiddenIn(lib).has(id));

  function checkVersion(obj, what) {
    const v = obj && obj.formatVersion;
    if (typeof v === 'number' && v > FORMAT_VERSION) {
      const err = new Error(`${what} was made by a newer version of enWriter (format ${v}). Update enWriter to open it. Nothing was changed.`);
      err.code = 'NEWER_FORMAT';
      throw err;
    }
  }

  const readJson = async (file) => (await inspectJson(file)).data;

  // True when a book folder has something a blank book.json would hide: body files with text, or snapshots.
  async function hasContent(dir) {
    try {
      for (const n of await fs.readdir(path.join(dir, 'Files'))) {
        if (n.endsWith('.html') && (await fs.stat(path.join(dir, 'Files', n))).size > 0) return true;
      }
    } catch { /* no Files folder */ }
    try { return (await fs.readdir(path.join(dir, 'Snapshots'))).some((n) => !n.startsWith('.')); } catch { return false; }
  }
  // null when the book can be opened; otherwise why not.
  async function bookProblem(dir) {
    const r = await inspectJson(path.join(dir, 'book.json'));
    if (r.status === 'ok') {
      try { validateBook(r.data); }
      catch (err) { if (err.code === 'INVALID_BOOK') return 'invalid'; throw err; }
      return null;
    }
    if (r.status === 'missing' && !(await hasContent(dir))) return null;
    return r.status;
  }
  const problemText = 'This book’s book.json is damaged or cannot be read. It was left as it is. Open the book from Home to recover it.';

  // ---- the open book ----------------------------------------------------------------------
  let open = null;   // id is the on-disk identity, key is the renderer's session handle

  function requireOpen() {
    if (!open) throw new Error('No book is open');
    return open;
  }
  const bookJson = () => checked(requireOpen().dir, 'book.json');
  const fileFor = (id) => {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('Invalid chapter id');
    return checked(requireOpen().dir, 'Files', id + '.html');
  };

  // ---- writing history (0.8.3) ----------------------------------------------------------------
  let log = null;   // { dir, h } for the open book
  function history() {
    const { dir } = requireOpen();
    if (!log || log.dir !== dir) log = { dir, h: historyModule.open(dir) };
    return log.h;
  }
  // A history failure never stops the writing itself being saved; the gap shows up as unattributed.
  async function logged(fn) {
    try { await fn(history()); return true; } catch (err) { console.warn('History:', err.message); return false; }
  }
  async function closeHistory() {
    const was = log;
    log = null;
    if (was) { try { await was.h.close(); } catch (err) { console.warn('History:', err.message); } }
  }

  // ---- project snapshots (part 7e) ------------------------------------------------------------
  // Everything about snapshots lives in snapshots.js; it only needs to know where the open book is.
  const snaps = snapshotsModule.create({ getDir: () => requireOpen().dir, shell, writeAtomic });
  // While a restore swaps the files, writes from the renderer are dropped rather than landing mid-swap.
  const writesPaused = () => snaps.isRestoring();

  const backups = backupModule.create({
    userData: app.getPath('userData'), libraryRoot, shell, dialog, writeAtomic,
    warn: onBackupWarning, publish: restoreCopy,
    visibility: async () => {
      const { lib } = await readLibrary(await libraryRoot());
      const hidden = hiddenIn(lib);
      return (id) => ({ private: hidden.has(id), locked: lib.hideAll || (hidden.has(id) && !ps.isUnlocked()),
        shelfLocked: !!(secret || lost) && !ps.isUnlocked() });
    }
  });

  // The manifest describes a complete package. Publish a separate identity only
  // after verifying the staged bytes, so a crash never displaces the live book.
  async function restoreCopy(source, manifest, hidden) {
    const root = await libraryRoot();
    if (relocating || !canWrite((await readLibrary(root)).lib)) throw new Error('The library is unavailable.');
    const id = randomUUID();
    const stage = path.join(root, '.recover-' + id);
    const title = (manifest.title.slice(0, 180) || 'Untitled') + ' (recovered)';
    await fs.mkdir(stage);
    try {
      await copyTree(source, stage, { reserved: true });
      if ((await backupModule.inventory(stage)).digest !== manifest.digest) throw new Error('The recovered copy did not pass verification.');
      const index = await readJson(path.join(stage, 'book.json'));
      validateBook(index);
      index.title = title;
      await writeAtomic(path.join(stage, 'book.json'), encodeBook(index));
      await writeInfo(stage, id);
      const { lib } = await readLibrary(root);
      if (relocating || root !== await libraryRoot() || !canWrite(lib) || isHiddenNow(lib, manifest.bookId)) throw new Error('The library changed. Retry recovery.');
      if ((hidden || hiddenIn(lib).has(manifest.bookId)) && lib.privateShelf) {
        if (!ps.isUnlocked()) throw new Error('Unlock the private shelf first.');
        lib.privateShelf.books.push(id);
        await writeLibrary(root, lib);
      }
      await fs.rename(stage, path.join(root, await uniqueFolder(root, title)));
      return { id, title };
    } catch (err) {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  function changed() { if (open) open.revision++; }
  async function autoBackup(reason, now = Date.now()) {
    const book = open;
    if (!book || writesPaused() || relocating) return;
    const revision = book.revision;
    if (reason === 'scheduled') {
      if (revision === book.savedRevision || book.running) return;
      const options = await backups.settings();
      if (!options.enabled || book !== open || now - book.last < options.minutes * 60000) return;
    }
    book.running = true;
    try {
      const result = await backups.automatic(book, reason);
      if (result) { book.last = now; book.savedRevision = revision; }
    } finally { book.running = false; }
  }
  async function finishSession() {
    await closeHistory();
    await autoBackup('session');
    await backups.idle();
  }

  // ---- scanning packages ------------------------------------------------------------------
  // Packages are the truth; library.json only adds shelves, order and colour on top.
  async function scanBooks(root) {
    const books = [];
    let unidentified = 0;
    let entries = [];
    try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { /* empty */ }
    for (const ent of entries) {
      if (!ent.name.toLowerCase().endsWith(EXT)) continue;
      if (ent.isSymbolicLink()) { unidentified++; continue; }
      if (!ent.isDirectory()) continue;
      const dir = path.join(root, ent.name);
      try {
        for (const name of ['info.json', 'info.json.bak', 'cover.webp']) await checked(dir, 'Meta', name);
        await checked(dir, 'book.json');
      } catch (err) {
        if (err.code !== 'UNSAFE_PATH') throw err;
        unidentified++;
        continue;
      }
      const valid = (i) => i && typeof i.bookId === 'string' && ID_RE.test(i.bookId);
      const infoFile = path.join(dir, 'Meta', 'info.json');
      let info = await readJson(infoFile);
      if (!valid(info)) info = await readJson(bakOf(infoFile));
      if (!valid(info)) { unidentified++; continue; }
      let newer = false;
      try { checkVersion(info, ent.name); } catch { newer = true; }
      let book = newer ? null : await readJson(path.join(dir, 'book.json'));
      if (book) {
        try { validateBook(book); }
        catch (err) { newer = err.code === 'NEWER_FORMAT'; book = null; }
      }
      let hasCover = false;
      try { await fs.access(path.join(dir, 'Meta', 'cover.webp')); hasCover = true; } catch { /* none */ }
      // Shown on the Home cover on hover. Words are the sum of the scenes (older saves kept them
      // on the chapter); "edited" is when book.json was last written, which every text save does.
      let words = 0;
      if (book && Array.isArray(book.chapters)) {
        for (const ch of book.chapters) {
          if (ch && Array.isArray(ch.scenes) && ch.scenes.length) for (const sc of ch.scenes) words += Number(sc && sc.words) || 0;
          else words += Number(ch && ch.words) || 0;
        }
      }
      let edited = null;
      try { edited = (await fs.stat(path.join(dir, 'book.json'))).mtimeMs; } catch { /* none */ }
      books.push({
        id: info.bookId,
        folder: ent.name,
        dir,
        title: (book && book.title) || ent.name.slice(0, -EXT.length),
        created: info.created || null,
        hasCover,
        words,
        edited,
        newerFormat: newer
      });
    }
    books.unidentified = unidentified;
    return books;
  }

  // A native picker or OS launch is the only way to register an outside book.
  // Use a session handle so a copied package cannot select its namesake in the library.
  const outside = new Map();
  async function inspectPackage(file) {
    if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== EXT) throw new Error('Select a .mwt book folder.');
    await checked(file);
    if (!(await fs.lstat(file)).isDirectory()) throw new Error('An enWriter book must be a .mwt folder.');
    const dir = await fs.realpath(file);
    const parent = path.dirname(dir);
    if (parent.split(path.sep).some((name) => name.toLowerCase().endsWith(EXT))) throw new Error('Select the outer book folder.');
    const root = await fs.realpath(await libraryRoot());
    const external = path.relative(parent, root) !== '';
    if (external) {
      await backups.checkLibrary(dir);
      if (path.basename(dir).toLowerCase() === 'book.mwt' &&
          (await inspectJson(await checked(parent, 'manifest.json'))).status !== 'missing') {
        throw new Error('Use Settings → Backups to restore a backup before editing it.');
      }
    }
    await checkTree(dir);
    let info = await readJson(await checked(dir, 'Meta', 'info.json'));
    if (!info || typeof info.bookId !== 'string' || !ID_RE.test(info.bookId)) {
      info = await readJson(await checked(dir, 'Meta', 'info.json.bak'));
    }
    const id = info?.bookId;
    if (typeof id !== 'string' || !ID_RE.test(id) || id.length > 200) throw new Error('The folder has no valid enWriter book identity.');
    checkVersion(info, 'This book');
    const { lib } = await readLibrary(root);
    if (isHiddenNow(lib, id)) throw new Error('Book unavailable. Unlock the private shelf if this book is private.');
    if (external) {
      for (const name of ['library.json', 'library.json.bak']) {
        const r = await inspectJson(await checked(parent, name));
        if (r.status === 'missing') continue;
        if (!r.data || cleanPrivate(r.data.privateShelf).books.includes(id)) {
          throw new Error('Open the source library in Settings to access this book.');
        }
        break;
      }
    } else {
      const matches = (await scanBooks(root)).filter((b) => b.id === id);
      if (matches.length !== 1 || path.relative(matches[0].dir, dir)) throw new Error('The book identity is missing or duplicated in this library.');
    }
    return { id, dir, external, folder: path.basename(dir), title: path.basename(dir).slice(0, -EXT.length) };
  }

  async function selectPackage(file) {
    const book = await inspectPackage(file);
    if (!book.external) return { id: book.id, external: false };
    for (const [key, previous] of outside) {
      if (previous.dir === book.dir && previous.id === book.id) return { id: key, external: true };
    }
    const key = 'external-' + randomUUID();
    outside.set(key, book);
    return { id: key, external: true };
  }

  async function selectedBook(key) {
    const selected = outside.get(key);
    if (!selected) return (await findBook(key, { allowOpen: true })).book;
    const book = await inspectPackage(selected.dir);
    if (book.id !== selected.id || !book.external) throw new Error('The selected book changed. Open it again.');
    return book;
  }

  // A hidden book is "not found" while the shelf is locked, for every action that names a book. The one
  // exception is opening the book that is already open (book.js puts the previous book back that way).
  async function findBook(id, { allowOpen = false } = {}) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('Invalid book id');
    const root = await libraryRoot();
    const { lib } = await readLibrary(root);
    if (isHiddenNow(lib, id) && !(allowOpen && open?.key === id)) throw new Error('Book not found');
    const hit = (await scanBooks(root)).find((b) => b.id === id);
    if (!hit) throw new Error('Book not found');
    if (!inside(root, hit.dir)) throw new Error('Book is outside the library');
    return { root, book: hit };
  }

  // ---- library.json -----------------------------------------------------------------------
  // A damaged or unreadable file is never written over. The last-good copy (.bak) stands in for it;
  // without one, a private shelf fails closed: every book stays hidden until the shelf is unlocked.
  async function readLibrary(root) {
    loadSettingsSync();
    await checked(root, 'library.json');
    await checked(root, 'library.json.bak');
    const main = await inspectJson(libFile(root));
    let raw = main.data;
    let fromBak = false;
    if (!raw) {
      raw = (await inspectJson(bakOf(libFile(root)))).data;
      fromBak = !!raw;
    }
    if (raw) checkVersion(raw, 'The library');
    const bad = main.status === 'damaged' || main.status === 'unreadable';
    const locked = !!(secret || lost);
    if (bad) {
      const note = raw ? 'The library file could not be read, so the last good copy is being used.'
        : 'The library file could not be read. ' + (locked && !ps.isUnlocked() ? 'Books are hidden until the private shelf is unlocked or reset.' : 'Your books are safe; shelves may need arranging again.');
      if (!notices.includes(note)) notices.push(note);
    }
    const lib = {
      formatVersion: FORMAT_VERSION,
      migrated: !!(raw && raw.migrated) || (bad && !raw),
      shelves: Array.isArray(raw && raw.shelves) ? raw.shelves : [],
      bookMeta: (raw && typeof raw.bookMeta === 'object' && raw.bookMeta) || {},
      // Part 7h, additive. Without a password the list means nothing, so it is dropped and its
      // books go back to a normal shelf the next time the library is saved.
      privateShelf: locked ? cleanPrivate(raw && raw.privateShelf) : null,
      hideAll: bad && !raw && locked && !ps.isUnlocked(),
      unwritable: main.status === 'unreadable',
      damaged: main.status === 'damaged'
    };
    return { lib, existed: !!raw && !fromBak };
  }

  // A library.json without the private shelf is written exactly as before (no extra key).
  async function writeLibrary(root, lib) {
    if (lib.unwritable || lib.hideAll) throw new Error('The library file cannot be read, so it was not changed.');
    const { formatVersion, migrated, shelves, bookMeta, privateShelf } = lib;
    const text = JSON.stringify({ formatVersion, migrated, shelves, bookMeta, ...(privateShelf ? { privateShelf } : {}) }, null, 2);
    const file = libFile(root);
    if ((await inspectJson(file)).status === 'damaged') await setAside(file);
    await writeAtomic(file, text);
    await writeAtomic(bakOf(file), text);
  }
  const canWrite = (lib) => !lib.unwritable && !lib.hideAll;

  // Make the shelves agree with what is on disk: drop missing books, append unshelved ones.
  function reconcile(lib, books) {
    const ids = new Set(books.map((b) => b.id));
    const seen = new Set();
    let changed = false;
    // Hidden books are claimed first, so they can never also sit on a normal shelf.
    // The hidden list is never pruned: a folder that is missing for a while (or has a damaged
    // info.json) must not come back in plain view.
    if (lib.privateShelf) for (const id of lib.privateShelf.books) seen.add(id);
    // With a book folder we cannot identify, an id that seems gone may be that book: leave it shelved.
    const keep = (id) => ids.has(id) || books.unidentified > 0;
    if (!lib.shelves.length) { lib.shelves.push({ id: randomUUID(), name: 'My Books', books: [] }); changed = true; }
    for (const sh of lib.shelves) {
      if (!Array.isArray(sh.books)) { sh.books = []; changed = true; }
      const kept = sh.books.filter((id) => keep(id) && !seen.has(id) && seen.add(id));
      if (kept.length !== sh.books.length) changed = true;
      sh.books = kept;
    }
    for (const b of books) {
      if (!seen.has(b.id)) { lib.shelves[0].books.push(b.id); changed = true; }
    }
    return changed;
  }

  function publicBook(b, meta) {
    return { id: b.id, title: b.title, created: b.created, hasCover: b.hasCover, words: b.words, edited: b.edited,
      color: (meta && typeof meta.color === 'string') ? meta.color : null, newerFormat: b.newerFormat };
  }

  let migrationNotice = null;
  const told = new Set();   // warnings already shown this session

  async function getLibrary(consumeNotice = false) {
    const root = await libraryRoot();
    const { lib, existed } = await readLibrary(root);
    await migrateIfNeeded(root, lib);
    const books = await scanBooks(root);
    if ((reconcile(lib, books) || !existed) && canWrite(lib)) await writeLibrary(root, lib);
    if (books.unidentified) {
      const note = `${books.unidentified} book folder(s) in your library have unreadable metadata or unsafe links. They were left as they are.`;
      if (!notices.includes(note)) notices.push(note);
    }
    // Only the renderer-facing library:get consumes the notice, so the internal call made by
    // novel:load cannot swallow it before the person sees it.
    const notice = migrationNotice;
    const warnings = consumeNotice ? notices.filter((n) => !told.has(n)) : [];
    warnings.forEach((n) => told.add(n));
    if (consumeNotice) migrationNotice = null;
    // While locked, hidden books are left out of everything and there is no `private` key at all.
    const unlocked = ps.isUnlocked();
    const hidden = hiddenIn(lib);
    const out = {
      formatVersion: FORMAT_VERSION,
      shelves: lib.shelves,
      books: books.filter((b) => !lib.hideAll && (unlocked || !hidden.has(b.id))).map((b) => publicBook(b, lib.bookMeta[b.id])),
      migrationNotice: notice,
      warnings,
      privateReset: lost && !secret && hidden.size > 0 || (lost && !secret && lib.hideAll)
    };
    if (unlocked && lib.privateShelf) out.private = { name: lib.privateShelf.name, books: [...lib.privateShelf.books] };
    return out;
  }

  // Accepts only the fields the renderer may change, with strict shape checks.
  async function putLibrary(input) {
    const root = await libraryRoot();
    const { lib } = await readLibrary(root);
    const books = await scanBooks(root);
    const ids = new Set(books.map((b) => b.id));
    if (!input || !Array.isArray(input.shelves) || input.shelves.length > 200) throw new Error('Invalid library');
    // Part 7h: which books are hidden can change only while unlocked. While locked the renderer
    // knows nothing about them, so whatever it sends is ignored for them and they stay as they are.
    const unlocked = ps.isUnlocked();
    const hiddenBefore = hiddenIn(lib);
    let hiddenNow = lib.privateShelf;
    if (unlocked && lib.privateShelf && input.private && typeof input.private === 'object') {
      const c = cleanPrivate(input.private);
      hiddenNow = { name: c.name, books: c.books.filter((id) => ids.has(id)) };
    }
    const hiddenSet = new Set(hiddenNow ? hiddenNow.books : []);
    const shelves = input.shelves.map((sh) => {
      if (!sh || typeof sh.id !== 'string' || !ID_RE.test(sh.id)) throw new Error('Invalid shelf id');
      const name = typeof sh.name === 'string' ? sh.name.slice(0, 200) : 'Shelf';
      const list = Array.isArray(sh.books) ? sh.books.filter((id) => typeof id === 'string' && ID_RE.test(id) && ids.has(id) && !hiddenSet.has(id)) : [];
      return { id: sh.id, name, books: list };
    });
    if (books.unidentified) {
      const sent = new Set(shelves.flatMap((s) => s.books));
      for (const old of lib.shelves) {
        const unknown = (Array.isArray(old.books) ? old.books : []).filter((id) => !ids.has(id) && !sent.has(id) && !hiddenSet.has(id));
        if (unknown.length && shelves.length) (shelves.find((s) => s.id === old.id) || shelves[0]).books.push(...unknown);
      }
    }
    lib.shelves = shelves;
    lib.privateShelf = hiddenNow && lib.privateShelf
      ? { name: hiddenNow.name, books: [...new Set([...hiddenNow.books, ...lib.privateShelf.books.filter((id) => !ids.has(id))])] }
      : hiddenNow;
    if (input.bookMeta && typeof input.bookMeta === 'object') {
      const meta = {};
      for (const [id, m] of Object.entries(input.bookMeta)) {
        if (!ids.has(id) || !m || typeof m !== 'object') continue;
        if (!unlocked && hiddenBefore.has(id)) continue;   // not the renderer's to set
        meta[id] = { color: typeof m.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(m.color) ? m.color : null };
      }
      // The colours of hidden books were never sent while locked; keep them as they were.
      if (!unlocked) for (const id of hiddenBefore) if (lib.bookMeta[id]) meta[id] = lib.bookMeta[id];
      lib.bookMeta = meta;
    }
    reconcile(lib, books);   // never lose a book because the renderer forgot to shelve it
    const newlyHidden = [...hiddenSet].filter((id) => !hiddenBefore.has(id));
    if (newlyHidden.length) await backups.protect(newlyHidden);
    await writeLibrary(root, lib);
    return true;
  }

  // ---- creating, renaming, trashing --------------------------------------------------------
  const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/g;
  function folderBase(title) {
    const t = String(title || '').replace(FORBIDDEN, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 80);
    return t || 'Untitled Novel';
  }

  async function uniqueFolder(root, title) {
    const base = folderBase(title);
    for (let n = 1; n < 1000; n++) {
      const name = (n === 1 ? base : `${base} ${n}`) + EXT;
      try { await fs.lstat(path.join(root, name)); } catch (err) { if (err.code === 'ENOENT') return name; throw err; }
    }
    return `${base} ${randomUUID().slice(0, 8)}${EXT}`;
  }

  function newBookData(title) {
    const first = { id: randomUUID(), title: 'Chapter 1', synopsis: '', scenes: [] };
    return { first, index: { schema: SCHEMA, title, chapters: [first] } };
  }

  async function writeInfo(dir, bookId, created) {
    const text = JSON.stringify({ formatVersion: FORMAT_VERSION, bookId, created: created || new Date().toISOString(), appVersion: app.getVersion() }, null, 2);
    await writeAtomic(path.join(dir, 'Meta', 'info.json'), text);
    await writeAtomic(path.join(dir, 'Meta', 'info.json.bak'), text);
  }

  async function createBook(title) {
    const root = await libraryRoot();
    if (!canWrite((await readLibrary(root)).lib)) throw new Error('The library file cannot be read, so no book was created.');
    const clean = (typeof title === 'string' && title.trim()) ? title.trim().slice(0, 200) : 'Untitled Novel';
    const folder = await uniqueFolder(root, clean);
    const dir = path.join(root, folder);
    if (!inside(root, dir)) throw new Error('Invalid book name');
    const id = randomUUID();
    await fs.mkdir(dir);
    await fs.mkdir(path.join(dir, 'Files'));
    await fs.mkdir(path.join(dir, 'Meta'), { recursive: true });
    const { first, index } = newBookData(clean);
    await writeAtomic(path.join(dir, 'Files', first.id + '.html'), '');
    await writeAtomic(path.join(dir, 'book.json'), encodeBook(index));
    await writeInfo(dir, id);
    const { lib } = await readLibrary(root);
    reconcile(lib, await scanBooks(root));
    await writeLibrary(root, lib);
    return { id, title: clean };
  }

  // ---- Plottr import (0.8.4). The file is only read. A book appears only once it is complete.
  let pending = null;
  async function plottrPick() {
    pending = null;
    const r = await dialog.showOpenDialog({ title: 'Import from Plottr', properties: ['openFile'], filters: [{ name: 'Plottr', extensions: ['pltr'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    if ((await fs.stat(file)).size > plottr.MAX_BYTES) throw new Error('That file is over 50 MB, so it was not imported.');
    const j = plottr.parse(await fs.readFile(file));
    pending = { j, name: path.basename(file, path.extname(file)) };
    return {
      books: plottr.books(j, pending.name).map((b) => {
        const c = plottr.convert(j, b.id, b.title);
        return { ...b, counts: c.counts, dropped: c.dropped, images: c.images.map((id) => ({ id, data: plottr.imageOf(j, id) })) };
      })
    };
  }

  async function plottrImport(bookId, thumbs) {
    const from = pending;
    const book = from && plottr.books(from.j, from.name).find((b) => b.id === bookId);
    if (!book) throw new Error('Choose the Plottr file again.');
    const root = await libraryRoot();
    if (!canWrite((await readLibrary(root)).lib)) throw new Error('The library file cannot be read, so no book was created.');
    const { index, files } = plottr.convert(from.j, book.id, book.title, thumbs && typeof thumbs === 'object' ? thumbs : {});
    if (!index.chapters.length) index.chapters.push(newBookData(book.title).first);
    validateBook(index);
    const id = randomUUID();
    let dir = path.join(root, '.import-' + id);
    // Only roll back a directory we created. A matching name alone proves no ownership.
    await fs.mkdir(dir);
    try {
      await fs.mkdir(path.join(dir, 'Files'));
      await fs.mkdir(path.join(dir, 'Meta'));
      for (const [key, text] of Object.entries(files)) await writeAtomic(path.join(dir, 'Files', key + '.html'), bodyFor(key, text));
      await writeAtomic(path.join(dir, 'book.json'), encodeBook(index));
      await writeInfo(dir, id);
      const dest = path.join(root, await uniqueFolder(root, book.title));
      await fs.rename(dir, dest);
      dir = dest;
      const { lib } = await readLibrary(root);
      reconcile(lib, await scanBooks(root));
      await writeLibrary(root, lib);
    } catch (err) {
      await fs.rm(dir, { recursive: true, force: true });
      throw err;
    }
    pending = null;
    if (book.external) {
      const key = require('node:crypto').createHash('sha256').update(JSON.stringify([book.dir, book.id])).digest('hex');
      return { id, title: book.title, compileKey: 'external-' + key };
    }
    return { id, title: book.title };
  }

  async function renameBook(id, title) {
    await backups.idle();
    const { root, book } = await findBook(id);
    await checkTree(book.dir);
    if (book.newerFormat) throw new Error('This book needs a newer enWriter. Nothing was changed.');
    const clean = String(title || '').trim().slice(0, 200);
    if (!clean) throw new Error('A book needs a title');
    if (await bookProblem(book.dir)) throw new Error(problemText);
    const data = await readJson(path.join(book.dir, 'book.json'));
    validateBook(data);
    data.title = clean;
    await writeAtomic(path.join(book.dir, 'book.json'), encodeBook(data));
    // Move the folder too, unless the name would not change.
    let dir = book.dir;
    if (open?.key === id) await closeHistory();
    if (folderBase(clean) + EXT !== book.folder) {
      const folder = await uniqueFolder(root, clean);
      const next = path.join(root, folder);
      if (!inside(root, next)) throw new Error('Invalid book name');
      await fs.rename(book.dir, next);
      dir = next;
    }
    if (open?.key === id) open.dir = dir;
    return { id, title: clean };
  }

  async function deleteBook(id) {
    const { root, book } = await findBook(id);
    if (hiddenIn((await readLibrary(root)).lib).has(id)) await backups.protect([id]);
    if (open?.key === id) { await closeHistory(); open = null; }
    await backups.automatic(book, 'before-delete');
    await shell.trashItem(book.dir);   // OS trash, never fs.rm: the user can always get it back
    const { lib } = await readLibrary(root);
    reconcile(lib, await scanBooks(root));
    delete lib.bookMeta[id];
    for (const sh of lib.shelves) sh.books = sh.books.filter((x) => x !== id);
    if (lib.privateShelf) lib.privateShelf.books = lib.privateShelf.books.filter((x) => x !== id);
    if (canWrite(lib)) await writeLibrary(root, lib);
    return true;
  }

  // Cover images live in Meta/cover.webp. The renderer sends a data URL it made itself; we accept
  // only a webp data URL of a sane size and decode it here, so nothing else can be written.
  const COVER_RE = /^data:image\/webp;base64,([A-Za-z0-9+/]+={0,2})$/;
  const COVER_MAX = 3 * 1024 * 1024;

  async function getCover(id) {
    const { book } = await findBook(id);
    try {
      const file = path.join(book.dir, 'Meta', 'cover.webp');
      if ((await fs.stat(file)).size > COVER_MAX) return null;
      const url = 'data:image/webp;base64,' + (await fs.readFile(file)).toString('base64');
      return picture(url) ? url : null;
    } catch { return null; }
  }

  async function setCover(id, dataUrl) {
    const { book } = await findBook(id);
    if (book.newerFormat) throw new Error('This book needs a newer enWriter. Nothing was changed.');
    const file = path.join(book.dir, 'Meta', 'cover.webp');
    if (dataUrl === null) { await fs.rm(file, { force: true }); if (open?.key === id) changed(); return true; }
    const m = typeof dataUrl === 'string' && dataUrl.length <= COVER_MAX * 1.4 ? COVER_RE.exec(dataUrl) : null;
    if (!m || !picture(dataUrl)) throw new Error('Invalid cover image');
    const buf = Buffer.from(m[1], 'base64');
    if (!buf.length || buf.length > COVER_MAX) throw new Error('Invalid cover image');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, buf);
    if (open?.key === id) changed();
    return true;
  }

  async function openBook(id) {
    const book = await selectedBook(id);
    await checkTree(book.dir);
    // The library scan also checks the fallback identity when info.json is damaged.
    if (book.newerFormat) throw Object.assign(new Error('This book needs a newer version of enWriter.'), { code: 'NEWER_FORMAT' });
    // A restore that was interrupted (crash, power cut) is finished before anything is read.
    await snaps.recover(book.dir);
    const reason = await bookProblem(book.dir);
    if (reason) return { id, title: book.title, recovery: { id, title: book.title, reason, snapshots: await snaps.listUsable(book.dir) } };
    if (open && open.key !== id) await finishSession();
    open = { id: book.id, key: id, dir: book.dir, revision: 0, savedRevision: -1, last: Date.now() };
    snaps.sweep(book.dir).catch(() => {});
    if (!book.external) try { await setSetting('lastBookId', book.id); } catch { /* not critical */ }
    return { id, title: book.title };
  }

  // ---- renderer-facing novel:load / writes (same channels as before) -----------------------
  const migrations = new Map();
  async function loadIndex(dir) {
    const file = await checked(dir, 'book.json');
    const original = await inspectJson(file);
    if (original.status === 'missing' && !(await hasContent(dir))) {
      const { first, index } = newBookData('Untitled Novel');
      await writeAtomic(path.join(dir, 'Files', first.id + '.html'), '');
      await writeAtomic(file, encodeBook(index));
      return index;
    }
    if (original.status !== 'ok') throw new Error(problemText);
    if (validateBook(original.data) === SCHEMA) return original.data;
    const { index, bodies } = await upgradeBook(original.data, async (id) => {
      const source = await checked(dir, 'Files', id + '.html');
      try { return bodyFor(id, await fs.readFile(source, { encoding: 'utf8', flag: readFlags })); }
      catch (err) { if (err.code === 'ENOENT') return ''; throw err; }
    });
    // Only the final atomic replacement makes the new scenes visible. Neither the
    // old index nor the original chapter bodies are removed during the upgrade.
    await autoBackup('before-upgrade');
    await writeAtomic(file + '.pre-schema-' + SCHEMA + '-' + randomUUID(), original.text);
    for (const { id, html } of bodies) await writeAtomic(await checked(dir, 'Files', id + '.html'), html);
    if ((await inspectJson(file)).text !== original.text) throw new Error('The book changed during upgrade. Reopen it to try again.');
    await writeAtomic(file, encodeBook(index));
    return index;
  }

  async function loadNovel() {
    if (!open) {
      // Old renderer code just calls novel:load: open the last book, else the first, else make one.
      const lib = await getLibrary();
      const s = await loadSettings();
      const usable = lib.books.filter((b) => !b.newerFormat);
      let pick = usable.find((b) => b.id === s.lastBookId) || usable[0];
      if (!pick) {
        if (lib.books.length) throw Object.assign(new Error('Every book in the library needs a newer enWriter.'), { code: 'NEWER_FORMAT' });
        pick = await createBook('Untitled Novel');
      }
      const opened = await openBook(pick.id);
      if (opened.recovery) throw new Error(problemText);
    }
    const { dir } = requireOpen();
    await checked(dir, 'Files');
    await checked(dir, 'book.json');
    await fs.mkdir(path.join(dir, 'Files'), { recursive: true });
    if (!migrations.has(dir)) migrations.set(dir, loadIndex(dir).finally(() => migrations.delete(dir)));
    const index = await migrations.get(dir);
    if (open?.dir !== dir) throw new Error('The open book changed.');
    await logged((h) => h.start(index, index.title));
    return index;
  }

  // choice: { snapshot: <id> } or { blank: true }. The bad book.json is kept beside the new one, and
  // no text file that still exists is overwritten: a snapshot only fills in what is missing.
  async function recoverBook(id, choice) {
    const book = outside.has(id) ? await selectedBook(id) : (await findBook(id)).book;
    if (book.newerFormat) throw Object.assign(new Error('This book needs a newer version of enWriter.'), { code: 'NEWER_FORMAT' });
    await checkTree(book.dir);
    if (!(await bookProblem(book.dir))) return true;
    const target = path.join(book.dir, 'book.json');
    let index;
    let from = null;
    if (choice && typeof choice.snapshot === 'string' && ID_RE.test(choice.snapshot)) {
      from = path.join(book.dir, 'Snapshots', choice.snapshot);
      index = await readJson(await checked(from, 'book.json'));
      if (!index) throw new Error('That snapshot is damaged or missing. Nothing was changed.');
      validateBook(index);
    } else if (choice && choice.blank === true) {
      index = newBookData(book.title).index;
    } else throw new Error('Unknown choice');
    await fs.mkdir(path.join(book.dir, 'Files'), { recursive: true });
    if (from) {
      for (const name of await fs.readdir(path.join(from, 'Files')).catch(() => [])) {
        try { await fs.copyFile(await checked(from, 'Files', name), path.join(book.dir, 'Files', name), require('node:fs').constants.COPYFILE_EXCL); }
        catch (err) { if (err.code !== 'EEXIST') throw err; }
      }
    } else await writeAtomic(path.join(book.dir, 'Files', index.chapters[0].id + '.html'), '');
    try { await setAside(target); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    await writeAtomic(target, encodeBook(index));
    try { const h = historyModule.open(book.dir); await h.sync(index, 'restore'); await h.close(); } catch (err) { console.warn('History:', err.message); }
    return true;
  }

  async function writeIndex(index) {
    if (validateBook(index) !== SCHEMA) throw new Error('An index must be upgraded before saving.');
    if (writesPaused()) return false;
    const file = await bookJson();
    if (validateBook(await readJson(file)) !== SCHEMA) throw new Error(problemText);
    await logged((h) => h.index(index));
    await writeAtomic(file, encodeBook(index));
    changed();
  }

  // ---- one-time migration of userData/novel ------------------------------------------------
  async function migrateIfNeeded(root, lib) {
    if (lib.migrated || !canWrite(lib)) return;
    const old = path.join(app.getPath('userData'), 'novel');
    let hasOld = false;
    try { hasOld = (await fs.stat(old)).isDirectory(); } catch { /* nothing to migrate */ }
    const books = await scanBooks(root);
    if (hasOld && !books.length) {
      await checkTree(old);
      try {
        const index = await readJson(path.join(old, 'index.json'));
        if (index) {
          validateBook(index);
          const title = (index.title && String(index.title).trim()) || 'Untitled Novel';
          const folder = await uniqueFolder(root, title);
          const dir = path.join(root, folder);
          await fs.mkdir(dir);
          await fs.mkdir(path.join(dir, 'Meta'));
          // Copy, never move: the original stays as a backup.
          try { await copyTree(path.join(old, 'chapters'), path.join(dir, 'Files')); }
          catch (err) { if (err.code !== 'ENOENT') throw err; await fs.mkdir(path.join(dir, 'Files')); }
          await writeAtomic(path.join(dir, 'book.json'), encodeBook(index));
          await writeInfo(dir, randomUUID());
          migrationNotice = `Your book “${title}” now lives in your library at ${root}. The original was left untouched.`;
        }
      } catch {
        // Copy failed half way: leave the flag unset so it is retried next launch.
        return;
      }
    }
    lib.migrated = true;
    reconcile(lib, await scanBooks(root));
    await writeLibrary(root, lib);
  }

  // ---- changing the library location (part 5e) -----------------------------------------------
  // The renderer never sends a path. It asks for a folder dialog (which records pickedFolder) and
  // then names an action; everything below works on that one remembered folder.
  let relocating = false;

  // Every file's relative path and size, so a copy can be compared with its source.
  // Reject entries that cannot be compared as ordinary files or directories.
  async function listTree(dir, base = dir, out = new Map()) {
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      const rel = path.relative(base, p);
      if (ent.isDirectory()) { out.set(rel + path.sep, 0); await listTree(p, base, out); }
      else if (ent.isFile()) out.set(rel, (await fs.stat(p)).size);
      else throw unsafe();
    }
    return out;
  }

  async function verifyCopy(srcDir, dstDir, newer) {
    const a = await listTree(srcDir), b = await listTree(dstDir);
    if (a.size !== b.size) return false;
    for (const [k, v] of a) if (b.get(k) !== v) return false;
    if ((await readJson(path.join(srcDir, 'Meta', 'info.json'))) && !(await readJson(path.join(dstDir, 'Meta', 'info.json')))) return false;
    // A book from a newer enWriter, or one that is already damaged, is copied as is.
    if (!newer && (await readJson(path.join(srcDir, 'book.json'))) && !(await readJson(path.join(dstDir, 'book.json')))) return false;
    return true;
  }


  // Looks at the folder the person picked and refuses the ones that can never work.
  async function checkFolder() {
    const p = pickedFolder;
    if (typeof p !== 'string') throw new Error('Choose a folder first.');
    let st = null;
    try { st = await fs.stat(p); } catch { /* handled below */ }
    if (!st || !st.isDirectory()) throw new Error('That folder cannot be read. Choose another one.');
    await checked(p);
    const real = await fs.realpath(p);
    await backups.checkLibrary(real);
    // A library cannot live inside a book: walk up through every parent.
    const hiddenHere = hiddenIn((await readLibrary(await libraryRoot())).lib);
    for (let d = real, prev = ''; d !== prev; prev = d, d = path.dirname(d)) {
      const info = await readJson(await checked(d, 'Meta', 'info.json'));
      if (d.toLowerCase().endsWith(EXT) || (info && typeof info.bookId === 'string')) {
        // A hidden book is not named while the shelf is locked.
        const secretBook = info && !ps.isUnlocked() && hiddenHere.has(info.bookId);
        throw new Error('That folder is inside a book' + (secretBook ? '' : ' (' + path.basename(d) + ')') + '. Choose a folder outside any .mwt book.');
      }
    }
    const current = await fs.realpath(await libraryRoot());
    const same = process.platform === 'linux' ? real === current : real.toLowerCase() === current.toLowerCase();
    if (same) throw new Error('That is already your library folder. Choose a different one.');
    // Probe for write access with a real file: permission bits do not tell the whole story.
    const probe = path.join(p, '.enwriter-write-test-' + randomUUID().slice(0, 8));
    try { await fs.writeFile(probe, '', { flag: 'wx' }); await fs.rm(probe, { force: true }); }
    catch { throw new Error('enWriter cannot write to that folder (it may be read-only). Choose a folder you can save to.'); }
    const entries = (await fs.readdir(p)).filter((n) => !n.startsWith('.'));
    await checked(p, 'library.json');
    await checked(p, 'library.json.bak');
    const theirMain = await inspectJson(libFile(p));
    const raw = theirMain.data || (await inspectJson(bakOf(libFile(p)))).data;
    if (!raw && theirMain.status !== 'missing') throw new Error('That folder has a library.json that cannot be read. Nothing was changed.');
    if (raw) {
      checkVersion(raw, 'The library in that folder');
      // The other library's hidden books (if any) are not counted while locked, same as our own.
      const theirs = secret ? cleanPrivate(raw.privateShelf) : { books: [] };
      const found = await scanBooks(p);
      const shown = ps.isUnlocked() ? found.length : found.filter((b) => !theirs.books.includes(b.id)).length;
      return { kind: 'library', books: shown, shelves: Array.isArray(raw.shelves) ? raw.shelves.length : 0 };
    }
    return { kind: entries.length ? 'other' : 'empty', books: 0, shelves: 0 };
  }

  async function inspectFolder() {
    const r = await checkFolder();
    return { path: pickedFolder, name: path.basename(pickedFolder) || pickedFolder, ...r };
  }

  async function libraryInfo() {
    const root = await libraryRoot();
    const { lib } = await readLibrary(root);
    const books = await scanBooks(root);
    // Hidden books are not counted while locked, and the private shelf is never counted as a shelf.
    const hidden = hiddenIn(lib);
    const count = books.filter((b) => !isHiddenNow(lib, b.id)).length;
    return { path: root, books: count, shelves: Math.max(1, lib.shelves.length) };
  }

  const rmQuiet = (dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => {});

  async function applyFolder(mode) {
    if (relocating) throw new Error('A library change is already running. Wait for it to finish.');
    if (!['move', 'fresh', 'open'].includes(mode)) throw new Error('Unknown action');
    relocating = true;
    try {
      await backups.idle();
      const dest = pickedFolder;
      const found = await checkFolder();
      const notes = [];
      let moved = 0;

      if (mode === 'open') {
        if (found.kind !== 'library') throw new Error('There is no enWriter library in that folder (no library.json). Nothing was changed.');
      } else if (found.kind === 'library') {
        throw new Error('That folder already holds a library. Choose “Open an existing library” instead. Nothing was changed.');
      } else if (mode === 'fresh') {
        await writeLibrary(dest, { formatVersion: FORMAT_VERSION, migrated: true, shelves: [{ id: randomUUID(), name: 'My Books', books: [] }], bookMeta: {} });
      } else {
        const srcRoot = await libraryRoot();
        const { lib } = await readLibrary(srcRoot);
        const books = await scanBooks(srcRoot);
        if (!canWrite(lib) || books.unidentified) throw new Error('Some library or book files cannot be read, so the library was not moved.');
        // Messages never name a hidden book while the shelf is locked.
        const hid = hiddenIn(lib);
        const nm = (b) => (!ps.isUnlocked() && hid.has(b.id) ? 'A book' : '“' + b.title + '”');
        const made = [];
        const rollback = async () => { for (const d of made) await rmQuiet(d); await rmQuiet(libFile(dest)); };
        for (const b of books) {
          const folder = await uniqueFolder(dest, b.folder.slice(0, -EXT.length));
          const to = path.join(dest, folder);
          let ok = false;
          try {
            await fs.mkdir(to);
            made.push(to);
            await copyTree(b.dir, to, { reserved: true });
            ok = await verifyCopy(b.dir, to, b.newerFormat);
          } catch { ok = false; }
          if (!ok) {
            await rollback();
            throw new Error(nm(b) + ' could not be copied and checked. Nothing was moved and all your books are still where they were.');
          }
        }
        try { await writeLibrary(dest, { ...lib, formatVersion: FORMAT_VERSION, migrated: true }); }
        catch { await rollback(); throw new Error('The library file could not be written in the new folder. Nothing was moved.'); }
        moved = books.length;
        // From here on the copies are good. Originals go to the OS trash, so even now nothing is lost.
        // Settings first: if that fails we undo and the originals are still untouched.
        try { await setSetting('libraryPath', dest); }
        catch { await rollback(); throw new Error('The new location could not be saved. Nothing was moved.'); }
        await closeHistory();
        open = null;
        ps.lock();
        for (const b of books) {
          try { await shell.trashItem(b.dir); }
          catch { notes.push(nm(b) + ' was copied but the original could not be removed from ' + srcRoot + '.'); }
        }
        return { mode, path: dest, moved, notes };
      }

      await setSetting('libraryPath', dest);
      await closeHistory();
      open = null;
      ps.lock();   // a different library: whatever was unlocked stays behind
      // The last-opened id belongs to the other library.
      try { await setSetting('lastBookId', null); } catch { /* not critical */ }
      return { mode, path: dest, moved, notes };
    } finally { relocating = false; }
  }

  // ---- private shelf: setup and removal (part 7h) -------------------------------------------------
  // Turning it on starts from an empty list: whatever an old library.json still says about hidden
  // books is dropped first, so no book ends up hidden behind a password it was not hidden with.
  async function enablePrivate(password) {
    if (ps.enabled()) throw new Error('A private shelf password is already set.');
    loadSettingsSync();
    if (lost) throw new Error('Show the hidden books first (on Home), then set a new password.');
    const root = await libraryRoot();
    const { lib, existed } = await readLibrary(root);   // no secret yet: privateShelf is null here
    if (existed) { reconcile(lib, await scanBooks(root)); await writeLibrary(root, lib); }
    await ps.set(password);
    const after = await readLibrary(root);
    after.lib.privateShelf = { name: 'Private', books: [] };
    await writeLibrary(root, after.lib);
    return true;
  }

  // Checks the password, moves every hidden book back to a normal shelf, and only then forgets the password.
  async function disablePrivate(password) {
    const r = await ps.check(password);
    if (!r.ok) return r;
    const root = await libraryRoot();
    const { lib } = await readLibrary(root);
    lib.privateShelf = null;                 // reconcile() puts every unshelved book on the first shelf
    lib.hideAll = false;                     // the password was just checked
    reconcile(lib, await scanBooks(root));
    await writeLibrary(root, lib);
    await ps.clear();
    return { ok: true };
  }

  // The explicit reset after the password was lost with a damaged settings.json.
  async function resetPrivate() {
    loadSettingsSync();
    if (secret || !lost) return false;
    const root = await libraryRoot();
    lost = false;
    try {
      const { lib } = await readLibrary(root);
      lib.privateShelf = null;
      reconcile(lib, await scanBooks(root));
      if (canWrite(lib)) await writeLibrary(root, lib);
      writeChain = writeChain.catch(() => {}).then(() => persist(serialise(settings)));
      await writeChain;
    } catch (err) { lost = true; throw err; }
    return true;
  }

  // ---- history view and report ------------------------------------------------------------------
  async function historyData() {
    const { dir } = requireOpen();
    const all = await history().read();
    const index = await readJson(await bookJson());
    validateBook(index);
    for (const ch of Array.isArray(index.chapters) ? index.chapters : []) {
      for (const sc of Array.isArray(ch.scenes) ? ch.scenes : []) {
        if (!sc || !ID_RE.test(sc.id)) continue;
        let text = '';
        try { text = textOfHtml(await fs.readFile(await checked(dir, 'Files', sc.id + '.html'), 'utf8')); } catch (err) { if (err.code !== 'ENOENT') continue; }
        if (all.records.length && text !== (all.texts.get(sc.id) || '')) all.problems.push({ seq: all.head.seq, text: `The scene “${String(sc.title || 'Untitled scene')}” no longer matches the log (changed outside enWriter since it was opened).` });
      }
    }
    return { all, index };
  }

  async function loadHistory() {
    const { all, index } = await historyData();
    return { title: String(index.title || ''), head: all.head, problems: all.problems, records: all.records.map((r) => ({ seq: r.seq, hash: r.hash, body: r.body })) };
  }

  async function exportHistory(opts) {
    const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && ID_RE.test(x)).slice(0, 5000) : []);
    const chapterIds = list(opts && opts.chapterIds);
    if (!chapterIds.length) return { ok: false, error: 'Choose at least one chapter.' };
    const { all, index } = await historyData();
    const { dir } = requireOpen();
    const appendix = [];
    if (opts.descriptions === true) {
      for (const ch of index.chapters.filter((c) => chapterIds.includes(c.id))) {
        if (ch.synopsis) appendix.push({ title: 'Synopsis: ' + (ch.title || 'Chapter'), text: String(ch.synopsis) });
        for (const sc of ch.scenes || []) if (sc.description) appendix.push({ title: 'Description: ' + (sc.title || 'Untitled scene'), text: String(sc.description) });
      }
    }
    for (const id of list(opts.noteIds)) {
      const note = (index.notes || []).find((n) => n.id === id);
      if (!note) continue;
      let text = '';
      try { text = textOfHtml(await fs.readFile(await checked(dir, 'Files', id + '.html'), 'utf8')); } catch { /* no body */ }
      appendix.push({ title: 'Note: ' + (note.name || 'Untitled'), text: text || String(note.legacy || '') });
    }
    const title = String(index.title || 'Untitled Novel');
    const html = await buildReport({ title, records: all.records, head: all.head, problems: all.problems, chapterIds, appendix });
    const name = title.replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').trim().slice(0, 80) || 'Novel';
    const r = await dialog.showSaveDialog({ title: 'Export writing history', defaultPath: path.join(app.getPath('documents'), name + ' - writing history.html'), filters: [{ name: 'Web page', extensions: ['html'] }] });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    await writeAtomic(r.filePath, html);
    return { ok: true, hash: all.head.hash };
  }

  // ---- IPC --------------------------------------------------------------------------------
  function register(ipcMain) {
    const h = (name, fn) => ipcMain.handle(name, (_e, ...args) => fn(...args));
    backups.register(h);
    require('./export').registerExport(h, dialog, shell, requireOpen);
    h('backup:create', async () => {
      const book = requireOpen();
      if (isHiddenNow((await readLibrary(await libraryRoot())).lib, book.id)) throw new Error('Book not found');
      const saved = await backups.save(book, 'manual');
      return { id: saved.id, created: saved.created };
    });

    h('novel:load', loadNovel);
    h('index:write', writeIndex);
    h('chapter:read', async (id) => {
      // A missing file is an empty scene. Any other failure must reach the renderer, or autosave would blank it.
      try {
        const file = await fileFor(id);
        if ((await fs.stat(file)).size > MAX_BODY) throw new Error('Chapter too large');
        return bodyFor(id, await fs.readFile(file, { encoding: 'utf8', flag: readFlags }));
      } catch (err) {
        if (err.code === 'ENOENT') return '';
        throw new Error('That text could not be read, so it was left as it is.');
      }
    });
    h('chapter:write', async (id, html, bursts, src) => {
      if (typeof html !== 'string') throw new Error('Invalid content');
      if (writesPaused()) return false;
      const file = await fileFor(id);
      html = bodyFor(id, html);
      // History first: an interrupted save is then recognised, not mistaken for tampering.
      const ok = await logged((log) => log.write(id, html, bursts, typeof src === 'string' ? src : null));
      await writeAtomic(file, html);
      changed();
      return ok ? undefined : 'history-failed';
    });
    h('history:load', loadHistory);
    h('history:export', exportHistory);
    h('chapter:create', async () => {
      const id = randomUUID();
      if (writesPaused()) return id;
      await writeAtomic(await fileFor(id), '');
      changed();
      return id;
    });
    h('chapter:delete', async (id) => {
      if (writesPaused()) return false;
      await fs.rm(await fileFor(id), { force: true });
      changed();
    });
    snaps.register((name, fn) => h(name, async (...args) => {
      if (name === 'snapshot:create' && args[0]?.kind === 'auto') await autoBackup('before-edit');
      if (name !== 'snapshot:restore') return fn(...args);
      await autoBackup('before-restore');
      const result = await fn(...args);
      changed();
      const index = await readJson(await bookJson());
      if (index) await logged((log) => log.sync(index, 'restore'));
      return result;
    }));

    // Part 7h. `status` says only whether the feature is on and whether it is unlocked.
    h('private:status', () => ps.status());
    h('private:set', enablePrivate);
    h('private:change', (current, next) => ps.change(current, next));
    h('private:unlock', (password) => ps.unlock(password));
    h('private:lock', () => ps.lock());
    h('private:disable', disablePrivate);
    h('private:reset', resetPrivate);
    h('book:recover', recoverBook);

    h('library:get', () => getLibrary(true));
    h('library:write', putLibrary);
    h('book:create', createBook);
    h('plottr:pick', plottrPick);
    h('plottr:import', plottrImport);
    h('plottr:cancel', () => { pending = null; return true; });
    h('book:next-package', () => packageQueue ? packageQueue.next(async (file) => {
      try { return await selectPackage(file); }
      catch (err) { return { error: err.code ? 'The selected book folder could not be read.' : err.message }; }
    }) : null);
    h('book:choose-package', async () => {
      const pick = await dialog.showOpenDialog({ title: 'Open enWriter book (.mwt)',
        properties: process.platform === 'darwin' ? ['openFile', 'openDirectory'] : ['openDirectory'] });
      return pick.canceled || !pick.filePaths[0] ? null : selectPackage(pick.filePaths[0]);
    });
    h('book:open', openBook);
    h('book:close', async () => { await finishSession(); open = null; return true; });
    h('book:rename', renameBook);
    h('book:delete', deleteBook);
    h('book:cover-get', getCover);
    h('book:cover-set', setCover);
    h('book:reveal', async (id) => {
      const book = outside.has(id) ? await selectedBook(id) : (await findBook(id)).book;
      shell.showItemInFolder(book.dir);
      return true;
    });
    h('library:choose-folder', async () => {
      const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      pickedFolder = r.filePaths[0];
      return pickedFolder;
    });
    h('library:inspect-folder', inspectFolder);
    h('library:apply-folder', applyFolder);
    h('library:info', libraryInfo);
    h('library:reveal', async () => {
      const root = await libraryRoot();
      // Select library.json when there is one so the folder opens; otherwise open the folder itself.
      try { await fs.access(libFile(root)); shell.showItemInFolder(libFile(root)); } catch { await shell.openPath(root); }
      return true;
    });
    // Blocking read so the page can set theme, accent and zoom before its first paint.
    ipcMain.on('settings:get-sync', (e) => { e.returnValue = exposed(loadSettingsSync()); });
    h('settings:get', async () => exposed(await loadSettings()));
    h('settings:set', setSetting);
  }

  // Once per launch: deleted snapshots older than a week go to the OS trash, in every book of the library.
  async function startup() {
    const root = await libraryRoot();
    for (const b of await scanBooks(root)) {
      try {
        await snaps.sweep(b.dir);
        // Keep a copy of the book's identity, so a damaged info.json cannot make it vanish.
        const info = path.join(b.dir, 'Meta', 'info.json');
        const r = await inspectJson(info);
        if (r.data && !b.newerFormat && (await inspectJson(bakOf(info))).status === 'missing') await writeAtomic(bakOf(info), r.text);
      } catch { /* next launch */ }
    }
  }

  return { register, startup, closeHistory, finishSession, tick: (now) => autoBackup('scheduled', now),
    lockPrivate: () => ps.lock(), getSettings: loadSettingsSync, onSettingChange: (cb) => { changeListeners.push(cb); } };
}

module.exports = { create, FORMAT_VERSION, SPELL_LANGUAGES, sanitiseWords };
