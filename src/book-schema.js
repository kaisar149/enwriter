'use strict';
// Package format (Meta/info.json) and manuscript schema evolve independently.
const { randomUUID } = require('node:crypto');
const { textOfHtml } = require('./renderer/history/text');
const FORMAT_VERSION = 1;
const SCHEMA = 2;

function invalid(field) {
  throw Object.assign(new Error('Invalid book data at ' + field + '. Nothing was changed.'), { code: 'INVALID_BOOK' });
}
function record(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
}
function strings(obj, fields, at) {
  for (const key of fields) if (obj[key] !== undefined && typeof obj[key] !== 'string') invalid(at + '.' + key);
}
function list(value, at) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid(at);
  return value;
}
function identifier(value, at) {
  if (typeof value !== 'string' || !/^[\w-]{1,200}$/.test(value)) invalid(at);
}
function rows(value, at, visit, seen = new Set()) {
  for (const [i, item] of list(value, at).entries()) {
    const field = at + '[' + i + ']';
    record(item, field);
    identifier(item.id, field + '.id');
    const key = item.id.toLowerCase();
    if (seen.has(key)) invalid(field + '.id');
    seen.add(key);
    visit(item, field);
  }
}
function references(obj, keys, at) {
  for (const k of keys) {
    // Older scene references can be names. The store resolves them after loading.
    if (list(obj[k], at + '.' + k).some((v) => typeof v !== 'string')) invalid(at + '.' + k);
  }
}
function words(obj, at) {
  if (obj.words !== undefined && (!Number.isSafeInteger(obj.words) || obj.words < 0)) invalid(at + '.words');
}
function checkJson(value, depth = 0) {
  if (depth > 48 || (typeof value === 'number' && !Number.isFinite(value))) invalid('book');
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) invalid(key);
      checkJson(value[key], depth + 1);
    }
  }
}

function validateBook(book) {
  record(book, 'book');
  const version = book.schema === undefined ? 1 : book.schema;
  if ((Number.isInteger(version) && version > SCHEMA) ||
      (Number.isInteger(book.formatVersion) && book.formatVersion > FORMAT_VERSION)) {
    throw Object.assign(new Error('This book needs a newer version of enWriter. Nothing was changed.'), { code: 'NEWER_FORMAT' });
  }
  if (![1, SCHEMA].includes(version)) invalid('schema');
  if (book.formatVersion !== undefined && book.formatVersion !== FORMAT_VERSION) invalid('formatVersion');
  checkJson(book);
  strings(book, ['title'], 'book');
  if (!Array.isArray(book.chapters) || !book.chapters.length) invalid('chapters');
  const files = new Set();
  rows(book.chapters, 'chapters', (ch, at) => {
    strings(ch, ['title', 'synopsis'], at);
    words(ch, at);
    if (ch.dropcap !== undefined) record(ch.dropcap, at + '.dropcap');
    if (ch.migrated !== undefined && typeof ch.migrated !== 'boolean') invalid(at + '.migrated');
    if (version === SCHEMA && !Array.isArray(ch.scenes)) invalid(at + '.scenes');
    rows(ch.scenes, at + '.scenes', (scene, where) => {
      strings(scene, ['title', 'plotline', 'description', 'notes', 'color', 'status'], where);
      if (scene.plotline) identifier(scene.plotline, where + '.plotline');
      words(scene, where);
      references(scene, ['characters', 'places', 'tags', 'noteIds'], where);
    }, files);
  }, files);
  function named(obj, at) {
    if (typeof obj.name !== 'string') invalid(at + '.name');
    strings(obj, ['color'], at);
  }
  rows(book.plotlines, 'plotlines', named);
  if (book.categories !== undefined) record(book.categories, 'categories');
  for (const kind of ['characters', 'places', 'notes', 'tags']) {
    rows(book.categories?.[kind], 'categories.' + kind, named);
    rows(book[kind], kind, (e, at) => {
      named(e, at);
      strings(e, ['category', 'short', 'preview', 'legacy'], at);
      if (e.hasThumb !== undefined && typeof e.hasThumb !== 'boolean') invalid(at + '.hasThumb');
      references(e, ['aliases', 'tags'], at);
      for (const a of list(e.attributes, at + '.attributes')) {
        record(a, at + '.attributes');
        if (typeof a.k !== 'string' || typeof a.v !== 'string') invalid(at + '.attributes');
      }
    }, files);
  }
  rows(book.families, 'families', (family, at) => {
    named(family, at);
    rows(family.members, at + '.members', (m, field) => {
      if (m.x !== undefined && !Number.isFinite(m.x)) invalid(field + '.x');
      if (m.gen !== undefined && !Number.isInteger(m.gen)) invalid(field + '.gen');
    });
    rows(family.links, at + '.links', (l, field) => {
      for (const k of ['from', 'to', 'type']) identifier(l[k], field + '.' + k);
    });
  });
  rows(book.relationTypes, 'relationTypes', named);
  rows(book.darlings, 'darlings', (d, at) => {
    if (typeof d.kind !== 'string') invalid(at + '.kind');
    for (const k of ['restore', 'payload']) if (d[k] !== undefined) record(d[k], at + '.' + k);
  });
  for (const key of ['typography', 'goals', 'goalLog']) if (book[key] !== undefined) record(book[key], key);
  return version;
}

function encodeBook(book) {
  validateBook(book);
  return JSON.stringify(book, null, 2);
}

// Prepare all reads before writing. Leave legacy chapter files and unknown fields intact.
async function upgradeBook(book, readChapter) {
  if (validateBook(book) === SCHEMA) return { index: book, bodies: [] };
  const index = structuredClone(book);
  const bodies = [];
  index.plotlines ??= [];
  if (!index.plotlines.length) index.plotlines.push({ id: randomUUID(), name: 'Main Plot', color: '#e8caa4' });
  for (const ch of index.chapters) {
    ch.scenes ??= [];
    if (!ch.migrated) {
      const html = await readChapter(ch.id);
      if (!html.trim() && ch.words > 0) invalid('missing chapter text');
      if (html.trim()) {
        const id = randomUUID();
        const words = (textOfHtml(html).match(/\S+/g) || []).length;
        ch.scenes.unshift({ id, title: '', plotline: index.plotlines[0].id, status: 'draft', words });
        ch.migrated = true;
        bodies.push({ id, html });
      }
    }
    delete ch.words;
  }
  index.schema = SCHEMA;
  validateBook(index);
  return { index, bodies };
}

module.exports = { FORMAT_VERSION, SCHEMA, validateBook, encodeBook, upgradeBook };
