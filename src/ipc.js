'use strict';
const MiB = 1024 * 1024;
const { picture } = require('./renderer/content-policy');
const string = (max) => (v) => typeof v === 'string' && v.length <= max;
const id = (v) => string(200)(v) && /^[\w-]+$/.test(v);
const bool = (v) => typeof v === 'boolean';
const optional = (check) => (v) => v === undefined || check(v);
const record = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const ids = (v) => Array.isArray(v) && v.length <= 5000 && v.every(id);
const invalid = () => { throw new Error('Invalid or oversized IPC request'); };

// Bound traversal before any JSON encoding, history processing or disk access.
// Account for repeated references each time they would be serialized.
function budget(value, remaining) {
  let nodes = 0;
  function visit(v, depth) {
    if (++nodes > 1000000 || depth > 48 || (remaining -= 8) < 0) invalid();
    if (v == null || bool(v) || Number.isFinite(v)) return;
    if (typeof v === 'string') {
      if (v.length > remaining || (remaining -= Buffer.byteLength(v)) < 0) invalid();
    } else if (Array.isArray(v)) {
      if (v.length > 250000) invalid();
      for (const item of v) visit(item, depth + 1);
    } else if (record(v)) {
      for (const k of Object.keys(v)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype' || k.length > 1024) invalid();
        remaining -= Buffer.byteLength(k);
        visit(v[k], depth + 1);
      }
    } else invalid();
  }
  visit(value, 0);
}

const rules = new Map();
function allow(names, checks = [], bytes = 16384) {
  for (const name of names.split(' ')) rules.set(name, { checks, bytes });
}
allow('novel:load chapter:create history:load library:get library:choose-folder library:inspect-folder library:info library:reveal book:close plottr:pick plottr:cancel private:status private:lock private:reset snapshot:list settings:get settings:get-sync spell:info');
allow('chapter:read chapter:delete book:open book:delete book:cover-get book:reveal snapshot:restore snapshot:remove snapshot:restore-removed snapshot:outline', [id]);
allow('close-ready window:focus-mode', [bool]);
allow('book:next-package book:choose-package');
allow('backup:status backup:create backup:choose backup:local');
allow('compile:cancel');
allow('compile:proof', [id, string(32 * MiB)], 32 * MiB);
allow('compile:docx', [id, v => record(v) && record(v.layout) && ['standard','reading'].includes(v.layout.base) &&
  [v.title, v.bookTitle, v.front, v.back].every(string(20000)) &&
  Array.isArray(v.chapters) && v.chapters.length > 0 && v.chapters.every(ch =>
    record(ch) && string(20000)(ch.heading) && Array.isArray(ch.scenes) && ch.scenes.length > 0 &&
    ch.scenes.every(scene => record(scene) && string(32 * MiB)(scene.html)))], 64 * MiB);
allow('backup:restore backup:verify', [id]);
allow('backup:configure', [(v) => record(v) && Object.keys(v).length === 3 && require('./backups').validOptions(v)]);
allow('spell:replace', [string(100)]);
allow('spell:set-language', [string(32)]);
allow('private:set private:unlock private:disable', [string(1024)]);
allow('private:change', [string(1024), string(1024)]);
allow('book:create', [string(1024)]);
allow('book:rename snapshot:rename', [id, string(1024)]);
allow('book:recover', [id, (v) => record(v) && Object.keys(v).length === 1 && (v.blank === true || id(v.snapshot))]);
allow('library:apply-folder', [(v) => ['open', 'move', 'fresh'].includes(v)]);
allow('settings:set', [(k) => string(100)(k) && k !== 'libraryPath', (v) => v !== undefined], 4 * MiB);
allow('library:write', [(v) => record(v) && Array.isArray(v.shelves)], 8 * MiB);
allow('index:write', [(v) => record(v) && Array.isArray(v.chapters)], 32 * MiB);
allow('chapter:write', [id, string(64 * MiB), (v) => v == null || (Array.isArray(v) && v.length <= 10000 && v.every(record)), (v) => v == null || string(40)(v)], 72 * MiB);
allow('history:export', [(v) => record(v) && ids(v.chapterIds) && optional(ids)(v.noteIds) && optional(bool)(v.descriptions)], 2 * MiB);
allow('snapshot:create', [optional((v) => record(v) && optional(bool)(v.force) && optional(string(1024))(v.label) && optional(string(64))(v.reason) && (v.kind === undefined || ['auto', 'manual'].includes(v.kind)))]);
allow('book:cover-set', [id, (v) => v === null || string(5 * MiB)(v)], 5 * MiB);
allow('plottr:import', [string(256), optional((v) => record(v) && Object.values(v).every((url) =>
  string(6000000)(url) && url.startsWith('data:image/webp;') && picture(url)))], 64 * MiB);
allow('family:export-png', [string(56 * MiB), optional(string(1024))], 57 * MiB);

function validate(name, args) {
  const rule = rules.get(name);
  if (!rule || args.length > rule.checks.length) invalid();
  budget(args, rule.bytes);
  if (!rule.checks.every((check, i) => check(args[i]))) invalid();
}

// Only explicitly enrolled application windows may call the main process.
function guardedIpc(ipc, url) {
  const windows = new WeakSet();
  const listeners = new WeakMap();
  function authorized(event) {
    try {
      const sender = event.sender;
      const frame = event.senderFrame;
      return windows.has(sender) && !sender.isDestroyed() && !!frame &&
        frame === sender.mainFrame && frame.url === url;
    } catch { return false; } // destroyed frame
  }
  return {
    trust(contents) { windows.add(contents); },
    handle(name, fn) {
      if (!rules.has(name)) invalid();
      ipc.handle(name, (event, ...args) => {
        if (!authorized(event)) throw new Error('Untrusted IPC sender');
        validate(name, args);
        return fn(event, ...args);
      });
    },
    on(name, fn) {
      if (!rules.has(name)) invalid();
      const wrapped = (event, ...args) => {
        try {
          if (!authorized(event)) invalid();
          validate(name, args);
        } catch {
          if (name === 'settings:get-sync') event.returnValue = null;
          return;
        }
        fn(event, ...args);
      };
      listeners.set(fn, wrapped);
      ipc.on(name, wrapped);
    },
    removeListener(name, fn) {
      const wrapped = listeners.get(fn);
      if (wrapped) ipc.removeListener(name, wrapped);
      listeners.delete(fn);
    }
  };
}
module.exports = { guardedIpc, validate };
