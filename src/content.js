'use strict';
const sanitize = require('sanitize-html');
const { tags, styles, link, picture } = require('./renderer/content-policy');
const MAX_BODY = 64 * 1024 * 1024;
const options = {
  allowedTags: tags,
  allowedAttributes: { '*': ['style'], a: ['href'], img: ['src', 'data-name', 'alt'], font: ['color', 'face', 'size'] },
  allowedStyles: { '*': Object.fromEntries(Object.entries(styles).map(([name, pattern]) => [name, [pattern]])) },
  nonTextTags: ['script', 'style', 'iframe', 'object', 'textarea', 'noscript', 'template', 'svg', 'math', 'title'],
  allowedSchemes: ['https', 'http', 'mailto'],
  allowedSchemesByTag: { img: ['data'] },
  allowProtocolRelative: false,
  nestingLimit: 100,
  transformTags: {
    a(tagName, attribs) {
      if (!link(attribs.href)) delete attribs.href;
      return { tagName, attribs };
    },
    img(tagName, attribs) {
      if (attribs['data-name']) attribs['data-name'] = attribs['data-name'].slice(0, 120);
      return { tagName, attribs };
    }
  },
  exclusiveFilter: ({ tag, attribs }) => tag === 'img' && !picture(attribs.src)
};

function bodyFor(id, html) {
  if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_BODY) throw new Error('Invalid or oversized chapter content');
  if (id.startsWith('thumb-')) {
    if (html && !picture(html)) throw new Error('Invalid thumbnail');
    return html;
  }
  const result = sanitize(html, options);
  if (Buffer.byteLength(result) > MAX_BODY) throw new Error('Chapter content is too large to save');
  return result;
}
module.exports = { bodyFor, picture, MAX_BODY };
