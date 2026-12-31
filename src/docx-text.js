'use strict';
const { parseDocument } = require('htmlparser2');
const { link } = require('./renderer/content-policy');

function escapeXml(value) {
  return value.toWellFormed().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '\ufffd')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function run(text, format = {}) {
  const props = (format.href ? '<w:rStyle w:val="Hyperlink"/>' : '') +
    (format.bold ? '<w:b/>' : '') + (format.italic ? '<w:i/>' : '') +
    (format.strike ? '<w:strike/>' : '') + (format.underline ? '<w:u w:val="single"/>' : '') +
    (format.vertical ? '<w:vertAlign w:val="' + format.vertical + '"/>' : '');
  const content = escapeXml(text).split(/(\r\n?|\n|\t)/).map((part, i) => i % 2
    ? part === '\t' ? '<w:tab/>' : '<w:br/>'
    : part && '<w:t xml:space="preserve">' + part + '</w:t>').join('');
  const xml = '<w:r>' + (props ? '<w:rPr>' + props + '</w:rPr>' : '') + content + '</w:r>';
  return format.href ? '<w:hyperlink r:id="' + format.href + '">' + xml + '</w:hyperlink>' : xml;
}

function paragraphs(html, addLink) {
  const result = [];
  let runs = [];
  function flush(empty = false) {
    // A lone br is the editor's placeholder in an empty paragraph.
    if (runs.length || empty) result.push(runs.length === 1 && runs[0] === breakRun ? '' : runs.join(''));
    runs = [];
  }
  const breakRun = '<w:r><w:br/></w:r>';
  function visit(node, inherited, depth) {
    if (depth > 128) throw Error('Scene formatting is nested too deeply.');
    if (node.type === 'text') {
      if (depth || node.data.trim() || runs.length) runs.push(run(node.data, inherited));
      return;
    }
    if (node.type !== 'tag') return;
    const tag = node.name;
    if (tag === 'br') return void runs.push(breakRun);
    const block = /^(p|div|h[1-6]|blockquote|li|ul|ol|pre|hr)$/.test(tag);
    if (block) flush();
    const before = result.length;
    const f = { ...inherited };
    if (tag === 'strong' || tag === 'b') f.bold = true;
    if (tag === 'em' || tag === 'i') f.italic = true;
    if (tag === 'u') f.underline = true;
    if (['s','strike','del'].includes(tag)) f.strike = true;
    if (tag === 'sup' || tag === 'sub') f.vertical = tag === 'sup' ? 'superscript' : 'subscript';
    if (tag === 'a' && link(node.attribs.href) && URL.canParse(node.attribs.href))
      f.href = addLink(new URL(node.attribs.href).href);
    for (const declaration of (node.attribs.style || '').toLowerCase().split(';')) {
      const [name, value = ''] = declaration.split(':').map(s => s.trim());
      if (name === 'font-weight') f.bold = /^(bold|[6-9]00)$/.test(value);
      if (name === 'font-style') f.italic = /^(italic|oblique)$/.test(value);
      if (name === 'text-decoration') {
        f.underline = value.includes('underline');
        f.strike = value.includes('line-through');
      }
    }
    for (const child of node.children) visit(child, f, depth + 1);
    if (block) flush(result.length === before);
  }
  for (const child of parseDocument(html).children) visit(child, {}, 0);
  flush();
  return result;
}
module.exports = { escapeXml, run, paragraphs };
