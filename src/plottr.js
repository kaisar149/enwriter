'use strict';
// Plottr (.pltr) -> enWriter book. Pure and read-only: the file is untrusted JSON.
const { randomUUID } = require('node:crypto');
const { picture: validPicture } = require('./renderer/content-policy');

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_ITEMS = 20000;
const list = (v) => (Array.isArray(v) ? v : []);
const objs = (v) => list(v).filter((x) => x && typeof x === 'object');
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const own = (o, k) => (Object.prototype.hasOwnProperty.call(obj(o), k) ? o[k] : undefined);
const clip = (v, n = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n) : '');
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const byPos = (a, b) => (a.position || 0) - (b.position || 0);

// Rich text (Slate) is rebuilt from a whitelist, so nothing from the file is ever used as markup.
const BLOCKS = { paragraph: 'p', 'heading-one': 'h1', 'heading-two': 'h2', 'heading-three': 'h3', 'block-quote': 'blockquote', 'bulleted-list': 'ul', 'numbered-list': 'ol', 'list-item': 'li' };
const MARKS = { bold: 'b', italic: 'i', underline: 'u', strike: 's', strikethrough: 's' };
function html(n, depth = 0) {
  if (depth > 30) return '';
  if (typeof n === 'string') return n.trim() ? `<p>${esc(n)}</p>` : '';
  if (Array.isArray(n)) return n.map((x) => html(x, depth + 1)).join('');
  if (!n || typeof n !== 'object') return '';
  if (typeof n.text === 'string') {
    return Object.keys(MARKS).reduce((t, m) => (n[m] === true && t ? `<${MARKS[m]}>${t}</${MARKS[m]}>` : t), esc(n.text));
  }
  const inner = list(n.children).map((x) => html(x, depth + 1)).join('');
  if (n.type === 'link' && /^(https?:|mailto:)/i.test(n.url)) return `<a href="${esc(String(n.url))}">${inner}</a>`;
  const tag = own(BLOCKS, n.type);
  return tag ? `<${tag}>${inner || '<br>'}</${tag}>` : inner;
}
function plain(n, depth = 0) {
  if (depth > 30) return '';
  if (typeof n === 'string') return n;
  if (Array.isArray(n)) return n.map((x) => plain(x, depth + 1)).join(n.some((x) => x && x.type) ? '\n' : '');
  if (!n || typeof n !== 'object') return '';
  return typeof n.text === 'string' ? n.text : plain(list(n.children), depth + 1);
}

function parse(buf) {
  if (buf.length > MAX_BYTES) throw new Error('That file is over 50 MB, so it was not imported.');
  let j;
  try { j = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')); } catch { throw new Error('That file is damaged or is not a Plottr file.'); }
  if (!j || !Array.isArray(j.cards) || !Array.isArray(j.lines) || !j.beats || typeof j.beats !== 'object') {
    throw new Error('This does not look like a supported Plottr file. It may be from a much older Plottr: open and save it in Plottr first.');
  }
  const n = ['cards', 'lines', 'characters', 'places', 'notes', 'tags'].reduce((t, k) => t + list(j[k]).length, 0);
  const beats = Array.isArray(j.beats) ? j.beats.length : Object.values(j.beats).reduce((t, b) => t + Object.keys(obj(obj(b).index)).length, 0);
  if (n + beats > MAX_ITEMS) throw new Error('That file has too many items to import.');
  return j;
}

function books(j, fileName = '') {
  const ids = list(obj(j.books).allIds);
  const fallback = clip(obj(j.series).name) || clip(fileName) || 'Imported book';
  return (ids.length ? ids : [1]).map((id) => ({ id: String(id), title: clip(obj(own(j.books, String(id))).title) || fallback }));
}

// Chapters in reading order. A parent beat gets a chapter only for cards placed directly on it.
function chapterList(j, bookId, used) {
  if (Array.isArray(j.beats)) return objs(j.beats).sort(byPos).map((b) => ({ beat: b.id, title: b.title === 'auto' ? '' : clip(b.title) }));
  const tree = obj(own(j.beats, bookId));
  const out = [];
  const seen = new Set();
  const walk = (parent, names, depth) => {
    const kids = list(own(tree.children, String(parent))).map((id) => own(tree.index, String(id))).filter(Boolean).sort(byPos);
    for (const b of kids) {
      if (seen.has(b.id) || depth > 10) continue;
      seen.add(b.id);
      const name = b.title === 'auto' ? '' : clip(b.title);
      const nested = list(own(tree.children, String(b.id))).length > 0;
      if (!nested || used.has(b.id)) out.push({ beat: b.id, title: [...names, name].filter(Boolean).join(': ') });
      if (nested) walk(b.id, name ? [...names, name] : names, depth + 1);
    }
  };
  walk(null, [], 0);
  return out;
}

const COLOURS = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', aqua: '#00ffff', orange: '#ffa500', purple: '#800080', pink: '#ffc0cb', gray: '#808080', grey: '#808080', dimgray: '#696969', mediumblue: '#0000cd', brown: '#a52a2a', teal: '#008080', navy: '#000080', maroon: '#800000', olive: '#808000', lime: '#00ff00', fuchsia: '#ff00ff', silver: '#c0c0c0' };
const colour = (v) => (/^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : own(COLOURS, clip(v).toLowerCase()) || '#6cace4');

// Only raster data URLs whose bytes match; anything else is left behind. Nothing is ever fetched.
function imageOf(j, id) {
  const data = obj(own(j.images, String(id))).data;
  const m = typeof data === 'string' && data.length < 8e6 && /^data:image\/[a-z+]+;base64,([A-Za-z0-9+/=]+)$/.exec(data);
  if (!m) return null;
  const head = Buffer.from(m[1].slice(0, 16), 'base64').toString('latin1');
  const type = head.startsWith('\x89PNG') ? 'png' : head.startsWith('\xff\xd8\xff') ? 'jpeg' : head.startsWith('GIF8') ? 'gif' : head.slice(8, 12) === 'WEBP' ? 'webp' : '';
  const url = type ? `data:image/${type};base64,${m[1]}` : null;
  return validPicture(url) ? url : null;
}

// thumbs: { plottrImageId: webp data URL re-encoded by the renderer }.
function convert(j, bookId, title, thumbs = {}) {
  const inBook = (e) => !list(e.bookIds).length || list(e.bookIds).map(String).includes(bookId);
  const files = {};
  const index = { schema: 2, title, plotlines: [], chapters: [], characters: [], places: [], notes: [], tags: [], categories: {} };
  const dropped = [];
  const note = (n, what) => { if (n) dropped.push(`${n} ${what}`); };
  const idMap = { characters: new Map(), places: new Map(), tags: new Map() };
  const images = new Set();

  const category = (kind, value) => {
    const def = objs(obj(j.categories)[kind]).find((c) => String(c.id) === String(value));
    const name = clip(def ? def.name : (typeof value === 'string' && !/^\d*$/.test(value) ? value : ''), 120);
    const cats = (index.categories[kind] ||= []);
    let hit = cats.find((c) => c.name === name);
    if (name && !hit) cats.push(hit = { id: randomUUID(), name });
    return hit ? hit.id : '';
  };
  const picture = (id) => {
    if (id === null || id === undefined || id === '') return '';
    if (imageOf(j, id)) images.add(String(id));
    const t = own(thumbs, String(id));
    return typeof t === 'string' && t.length < 6e6 && t.startsWith('data:image/webp;') && validPicture(t) ? t : '';
  };

  for (const t of objs(j.tags)) {
    const id = randomUUID();
    idMap.tags.set(t.id, id);
    index.tags.push({ id, name: clip(t.title), color: colour(t.color), short: '', category: category('tags', t.categoryId) });
  }
  const tagIds = (v) => [...new Set(list(v).map((x) => idMap.tags.get(x)).filter(Boolean))];

  for (const kind of ['characters', 'places']) {
    const custom = objs(obj(j.customAttributes)[kind]);
    const defs = new Map(objs(obj(j.attributes)[kind]).map((d) => [d.id, d]));
    for (const e of objs(j[kind]).filter(inBook).sort(byPos)) {
      const id = randomUUID();
      idMap[kind].set(e.id, id);
      let short = plain(e.description);
      let cat = e.categoryId;
      let tags = list(e.tags);
      const attributes = [];
      const body = [html(e.notes)];
      const add = (k, v) => { const s = clip(plain(v), 10000); if (k && s) attributes.push({ k: clip(k, 120), v: s }); };
      for (const a of custom) add(a.name, own(e, a.name));
      for (const a of objs(e.attributes)) {
        const d = defs.get(a.id);
        if (!d || (a.bookId !== 'all' && String(a.bookId) !== bookId)) continue;
        if (d.type !== 'base-attribute') add(d.name, a.value);
        else if (d.name === 'shortDescription') short = plain(a.value) || short;
        else if (d.name === 'category') cat = a.value || cat;
        else if (d.name === 'tags') tags = [...tags, ...list(a.value)];
        else if (d.name === 'description') body.unshift(html(a.value));
      }
      const thumb = picture(e.imageId);
      if (thumb) files['thumb-' + id] = thumb;
      files[id] = body.join('');
      index[kind].push({ id, name: clip(e.name), aliases: [], short: clip(short, 2000), tags: tagIds(tags), attributes, hasThumb: !!thumb, category: category(kind, cat) });
    }
  }

  const addNote = (name, body, extra = {}) => {
    const id = randomUUID();
    files[id] = body;
    index.notes.push({ id, name, preview: clip(body.replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' '), 120), tags: [], category: '', ...extra });
  };
  let noteLinks = 0;
  for (const n of objs(j.notes).filter(inBook).sort(byPos)) {
    noteLinks += list(n.characters).length + list(n.places).length;
    const pic = picture(n.imageId);
    addNote(clip(n.title), (pic ? `<p><img src="${pic}" alt=""></p>` : '') + html(n.content), { tags: tagIds(n.tags), category: category('notes', n.categoryId) });
  }
  const meta = obj(own(j.books, bookId));
  const series = obj(j.series);
  const details = ['premise', 'genre', 'theme'].map((k) => [k, clip(meta[k], 5000) || clip(series[k], 5000)]).filter((x) => x[1]);
  if (details.length) addNote('Book details', details.map(([k, v]) => `<p><b>${k[0].toUpperCase() + k.slice(1)}:</b> ${esc(v)}</p>`).join(''));

  const lines = objs(j.lines).filter((l) => l.bookId === undefined || String(l.bookId) === bookId).sort(byPos);
  const lineMap = new Map();
  for (const l of lines) {
    const id = randomUUID();
    lineMap.set(l.id, id);
    index.plotlines.push({ id, name: clip(l.title), color: colour(l.color) });
  }
  const order = [...lineMap.keys()];
  const cards = objs(j.cards).filter((c) => lineMap.has(c.lineId))
    .sort((a, b) => order.indexOf(a.lineId) - order.indexOf(b.lineId) || (a.positionWithinLine || 0) - (b.positionWithinLine || 0) || byPos(a, b));
  const placed = new Set();
  const sceneAttrs = objs(obj(j.customAttributes).scenes);
  let cardImages = 0;
  for (const ch of chapterList(j, bookId, new Set(cards.map((c) => c.beatId)))) {
    const scenes = cards.filter((c) => c.beatId === ch.beat).map((c) => {
      placed.add(c);
      if (c.imageId) cardImages++;
      const extra = sceneAttrs.map((a) => [clip(a.name, 120), plain(own(c, a.name)).trim()]).filter((x) => x[0] && x[1]).map(([k, v]) => `${k}: ${v}`);
      const id = randomUUID();
      files[id] = '';
      const link = (kind, v) => [...new Set(list(v).map((x) => idMap[kind].get(x)).filter(Boolean))];
      return { id, title: clip(c.title), plotline: lineMap.get(c.lineId), words: 0, description: clip([plain(c.description).trim(), ...extra].filter(Boolean).join('\n\n'), 100000),
        characters: link('characters', c.characters), places: link('places', c.places), tags: tagIds(c.tags), noteIds: [], color: '', status: 'idea' };
    });
    index.chapters.push({ id: randomUUID(), title: ch.title, synopsis: '', scenes });
  }

  const allBooks = books(j).length > 1;
  note(objs(j.cards).length - placed.size, `card(s) outside this book's timeline (series level${allBooks ? ' or other books' : ''}, or unplaced) are not imported`);
  note(objs(j.lines).length - lines.length, 'series or other-book plotline(s) are not imported');
  note(noteLinks, 'link(s) from notes to characters or places are not kept');
  note(cardImages, 'card image(s) are not imported');
  dropped.push('Templates, view settings, character/place/card colours, attached audio and extra text styling (fonts, sizes, colours) are not imported.');
  dropped.push('Card descriptions become plain-text scene descriptions; scenes start with no text.');
  const scenes = index.chapters.reduce((t, c) => t + c.scenes.length, 0);
  const counts = { chapters: index.chapters.length, scenes, plotlines: index.plotlines.length, characters: index.characters.length, places: index.places.length, notes: index.notes.length, tags: index.tags.length };
  for (const k of Object.keys(index.categories)) if (!index.categories[k].length) delete index.categories[k];
  return { index, files, counts, dropped, images: [...images] };
}

module.exports = { parse, books, convert, imageOf, MAX_BYTES };
