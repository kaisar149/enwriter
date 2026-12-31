'use strict';
// The main process and both editors use the same formatting and URL rules.
(() => {
  const tags = 'p div br h1 h2 h3 h4 h5 h6 blockquote ul ol li b strong i em u s strike del sub sup a span font img pre code hr mark'.split(' ');
  const color = /^(?:#[a-f\d]{3,8}|[a-z]{1,24}|rgba?\([\d.,% ]{1,64}\))$/i;
  const styles = {
    color, 'background-color': color,
    'text-align': /^(left|right|center|justify|start|end)$/,
    'line-height': /^(?:[0-4](?:\.\d{1,3})?|normal|\d{1,3}(?:\.\d+)?(?:px|%))$/,
    'font-weight': /^(normal|bold|[1-9]00)$/,
    'font-style': /^(normal|italic|oblique)$/,
    'font-size': /^(?:[\d.]{1,6}(?:px|pt|em|%)|small|medium|large)$/,
    'font-family': /^[\p{L}\d\s'",._-]{1,160}$/u,
    'text-decoration': /^(underline|line-through|none|underline line-through)$/,
    'white-space': /^(pre|pre-wrap|normal|break-spaces)$/,
    'margin-left': /^\d{1,3}(?:px|em)$/,
    'text-indent': /^-?[\d.]{1,6}(?:px|em)$/
  };
  function link(value) {
    if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u001f\u007f]/.test(value)) return false;
    return /^(?:https?:\/\/[^/\s]+|mailto:[^\s]+)/i.test(value);
  }
  function picture(value) {
    if (typeof value !== 'string' || value.length > 16 * 1024 * 1024) return false;
    const m = /^data:image\/(png|jpeg|gif|webp);base64,/.exec(value);
    if (!m) return false;
    const data = value.slice(m[0].length);
    if (data.length < 16 || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return false;
    const head = atob(data.slice(0, 16));
    switch (m[1]) {
      case 'png': return head.startsWith('\x89PNG\r\n\x1a\n');
      case 'jpeg': return head.startsWith('\xff\xd8\xff');
      case 'gif': return /^GIF8[79]a/.test(head);
      case 'webp': return head.startsWith('RIFF') && head.slice(8) === 'WEBP';
    }
  }
  const policy = { tags, styles, link, picture };
  if (typeof module !== 'undefined') module.exports = policy;
  else window.emw.contentPolicy = policy;
})();
