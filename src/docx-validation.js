'use strict';
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');
const { link } = require('./renderer/content-policy');

const elements = (doc, name) => Array.from(doc.getElementsByTagName(name));

// Only inspect packages produced by this exporter, before atomic replacement.
module.exports = async function validate(bytes) {
  try {
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const parser = new DOMParser({ onError(level, message) { throw Error(message); } });
    async function read(name, root) {
      const doc = parser.parseFromString(await zip.file(name).async('string'), 'application/xml');
      if (doc.documentElement.nodeName !== root) throw Error('Unexpected DOCX part');
      return doc;
    }
    const types = await read('[Content_Types].xml', 'Types');
    const parts = new Set();
    const expectedTypes = new Map([
      ['word/document.xml', 'document.main'], ['word/styles.xml', 'styles'],
      ['word/header1.xml', 'header'], ['word/footer1.xml', 'footer']
    ]);
    for (const el of elements(types, 'Override')) {
      const name = el.getAttribute('PartName').slice(1);
      if (!zip.file(name) || parts.has(name) || !expectedTypes.has(name) ||
          el.getAttribute('ContentType') !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.' +
            expectedTypes.get(name) + '+xml') return false;
      parts.add(name);
    }
    if (Object.values(zip.files).some(file => !file.dir && !parts.has(file.name) &&
        !['[Content_Types].xml','_rels/.rels','word/_rels/document.xml.rels'].includes(file.name))) return false;
    const root = await read('_rels/.rels', 'Relationships');
    const main = elements(root, 'Relationship');
    if (main.length !== 1 || main[0].getAttribute('Target') !== 'word/document.xml' ||
        !main[0].getAttribute('Type').endsWith('/officeDocument')) return false;
    const styles = await read('word/styles.xml', 'w:styles');
    const ids = new Set(elements(styles, 'w:style').map(el => el.getAttribute('w:styleId')));
    if (ids.size !== elements(styles, 'w:style').length ||
        !['Heading1','BodyText','SceneBreak'].every(id => ids.has(id))) return false;
    const refs = new Map();
    const rels = await read('word/_rels/document.xml.rels', 'Relationships');
    for (const el of elements(rels, 'Relationship')) {
      const id = el.getAttribute('Id');
      const type = el.getAttribute('Type').split('/').pop();
      const target = el.getAttribute('Target');
      if (!id || refs.has(id)) return false;
      if (type === 'hyperlink') {
        if (el.getAttribute('TargetMode') !== 'External' || !link(target)) return false;
      } else if (el.hasAttribute('TargetMode') || !parts.has('word/' + target) ||
        !['styles','header','footer'].includes(type) || target !== type + (type === 'styles' ? '' : '1') + '.xml') return false;
      refs.set(id, type);
    }
    if (!parts.has('word/document.xml') || ![...refs.values()].includes('styles')) return false;
    const doc = await read('word/document.xml', 'w:document');
    const body = elements(doc, 'w:body');
    if (body.length !== 1 || body[0].lastChild.nodeName !== 'w:sectPr' ||
        !elements(body[0], 'w:t').some(el => el.textContent.trim())) return false;
    const used = new Set();
    for (const [tag, type] of [['w:headerReference','header'], ['w:footerReference','footer'], ['w:hyperlink','hyperlink']]) {
      for (const el of elements(doc, tag)) {
        const id = el.getAttribute('r:id');
        if (refs.get(id) !== type) return false;
        used.add(id);
      }
    }
    for (const [id, type] of refs) if (type !== 'styles' && !used.has(id)) return false;
    const documents = [doc, styles];
    if (parts.has('word/header1.xml')) documents.push(await read('word/header1.xml', 'w:hdr'));
    if (parts.has('word/footer1.xml')) documents.push(await read('word/footer1.xml', 'w:ftr'));
    for (const part of documents) {
      for (const tag of ['w:pStyle','w:rStyle','w:basedOn','w:next']) {
        if (elements(part, tag).some(el => !ids.has(el.getAttribute('w:val')))) return false;
      }
    }
    return true;
  } catch { return false; }
};
