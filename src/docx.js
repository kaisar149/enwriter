'use strict';
const JSZip = require('jszip');
const { layout } = require('./renderer/presets');
const { escapeXml, run, paragraphs } = require('./docx-text');

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006';
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const part = (tag, body) => xml + '<w:' + tag + ' xmlns:w="' + w + '" xmlns:r="' + r + '">' + body + '</w:' + tag + '>';
const value = (tag, val) => '<w:' + tag + ' w:val="' + val + '"/>';
const paragraph = (style, runs, props = '') =>
  '<w:p><w:pPr>' + value('pStyle', style) + props + '</w:pPr>' + runs + '</w:p>';

function styles(s) {
  function style(id, name, props = '', runs = '') {
    return '<w:style w:type="paragraph" w:styleId="' + id + '"' + (id === 'Normal' ? ' w:default="1"' : '') + '>' +
      value('name', name) + (id === 'Normal' ? '' : value('basedOn', 'Normal')) +
      value('next', 'BodyText') + '<w:qFormat/><w:pPr>' + props + '</w:pPr><w:rPr>' + runs + '</w:rPr></w:style>';
  }
  const center = value('jc', 'center');
  return part('styles',
    style('Normal', 'Normal', '<w:spacing w:after="0"/>',
      '<w:rFonts w:ascii="' + s.font + '" w:hAnsi="' + s.font + '" w:cs="' + s.font + '"/>' + value('sz', s.size * 2)) +
    style('BodyText', 'Body Text', '<w:spacing w:line="' + s.spacing * 240 + '" w:lineRule="auto"/>' +
      '<w:ind w:firstLine="' + s.indent * 1440 + '"/>') +
    style('Heading1', 'heading 1', '<w:keepNext/><w:keepLines/><w:spacing w:after="240"/>' +
      (s.heading === 'Left' ? value('jc', 'left') : center) + value('outlineLvl', 0),
      '<w:b/>' + (s.heading === 'Small caps' ? '<w:smallCaps/>' : '') + value('sz', s.size * 2 + 6)) +
    style('Title', 'Title', center, '<w:b/>' + value('sz', s.size * 2 + 12)) +
    style('SceneBreak', 'Scene Break', '<w:keepNext/>' + center) +
    style('Header', 'header') + style('Footer', 'footer', center) +
    '<w:style w:type="character" w:styleId="Hyperlink">' + value('name', 'Hyperlink') +
      '<w:rPr>' + value('color', '184D88') + value('u', 'single') + '</w:rPr></w:style>');
}

function relationships(entries) {
  return xml + '<Relationships xmlns="' + pkg + '/relationships">' +
    entries.map(([type, target], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + r + '/' + type +
      '" Target="' + escapeXml(target) + '"' + (type === 'hyperlink' ? ' TargetMode="External"' : '') + '/>').join('') +
    '</Relationships>';
}

function build(model) {
  const s = layout(model.layout.base, model.layout);
  if (s.base === 'ebook') throw Error('Choose a print preset for DOCX.');
  const parts = {};
  const types = [];
  function addPart(name, type, content) {
    parts['word/' + name] = content;
    types.push('<Override PartName="/word/' + name +
      '" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' + type + '+xml"/>');
  }
  addPart('styles.xml', 'styles', styles(s));
  const refs = [['styles', 'styles.xml']];
  const links = new Map();
  function addLink(url) {
    if (!links.has(url)) links.set(url, 'rId' + refs.push(['hyperlink', url]));
    return links.get(url);
  }
  const [width, height] = { Letter: [12240,15840], A4: [11906,16838], A5: [8391,11906] }[s.paper];
  const margin = s.margin * 1440;
  const edge = Math.min(720, margin / 2);
  const paper = '<w:pgSz w:w="' + width + '" w:h="' + height + '"/>' +
    '<w:pgMar w:top="' + margin + '" w:right="' + margin + '" w:bottom="' + margin + '" w:left="' + margin +
    '" w:header="' + edge + '" w:footer="' + edge + '" w:gutter="0"/>';
  let section = '';
  function running(type, tag, content) {
    addPart(type + '1.xml', type, part(tag, content));
    section += '<w:' + type + 'Reference w:type="default" r:id="rId' + refs.push([type, type + '1.xml']) + '"/>';
  }
  const page = '<w:fldSimple w:instr=" PAGE ">' + run('1') + '</w:fldSimple>';
  const heading = model.chapters.find(ch => ch.heading)?.heading;
  let header = '';
  if (s.header === 'Book title') header = run(model.bookTitle);
  if (s.header === 'Chapter heading' && heading)
    header = '<w:fldSimple w:instr=" STYLEREF 1 ">' + run(heading) + '</w:fldSimple>';
  let tabs = '';
  if (s.pages === 'Top right') {
    tabs = '<w:tabs><w:tab w:val="right" w:pos="' + (width - 2 * margin) + '"/></w:tabs>';
    header += '<w:r><w:tab/></w:r>' + page;
  }
  if (header) running('header', 'hdr', paragraph('Header', header, tabs));
  if (s.pages === 'Bottom center') running('footer', 'ftr', paragraph('Footer', page));

  const body = [];
  if (model.title) body.push(paragraph('Title', run(model.title),
    '<w:sectPr>' + paper + value('vAlign', 'center') + '</w:sectPr>'));
  function matter(text) {
    if (text) for (const line of text.split(/\r\n?|\n/)) body.push(paragraph('BodyText', run(line)));
  }
  matter(model.front);
  for (const [i, chapter] of model.chapters.entries()) {
    let start = s.start === 'New page' && (i || model.front) ? '<w:pageBreakBefore/>' : '';
    if (chapter.heading) {
      body.push(paragraph('Heading1', run(chapter.heading), start));
      start = '';
    }
    let previous = false;
    for (const scene of chapter.scenes) {
      const lines = paragraphs(scene.html, addLink);
      if (!lines.some(Boolean)) continue;
      if (previous) body.push(paragraph('SceneBreak', run(s.separator)));
      for (const line of lines) {
        body.push(paragraph('BodyText', line, start));
        start = '';
      }
      previous = true;
    }
  }
  matter(model.back);
  addPart('document.xml', 'document.main', part('document', '<w:body>' + body.join('') +
    '<w:sectPr>' + section + paper + '<w:pgNumType w:start="1"/></w:sectPr></w:body>'));
  parts['[Content_Types].xml'] = xml + '<Types xmlns="' + pkg + '/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    types.join('') + '</Types>';
  parts['_rels/.rels'] = relationships([['officeDocument', 'word/document.xml']]);
  parts['word/_rels/document.xml.rels'] = relationships(refs);
  return parts;
}

async function render(model) {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(build(model))) zip.file(name, data, { createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
module.exports = { render, validate: require('./docx-validation') };
