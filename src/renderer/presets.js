'use strict';
(() => {
  // The schema is also the allowlist for saved presets and compiled layouts.
  const common = {
    heading: ['Heading style', ['Centered', 'Left', 'Small caps']],
    separator: ['Scene break', ['* * *', '#', '⁂', '']]
  };
  const print = {
    paper: ['Paper', ['Letter', 'A4', 'A5']],
    margin: ['Margins (in)', ['0.5', '0.75', '1', '1.25', '1.5']],
    font: ['Typeface', ['Times New Roman', 'Georgia', 'Garamond', 'Arial', 'Courier New']],
    size: ['Size (pt)', ['10', '11', '12', '13', '14', '16', '18']],
    spacing: ['Line spacing', ['1', '1.15', '1.5', '2']],
    indent: ['First line (in)', ['0', '0.25', '0.5', '0.75']],
    ...common,
    start: ['Chapter start', ['New page', 'Continuous']],
    header: ['Running header', ['None', 'Book title', 'Chapter heading']],
    pages: ['Page number', ['None', 'Top right', 'Bottom center']]
  };
  const ebook = { ...common, gap: ['Paragraph spacing', ['0', '0.5', '1']] };
  const standard = {
    paper: 'Letter', margin: '1', font: 'Times New Roman', size: '12', spacing: '2',
    indent: '0.5', heading: 'Centered', separator: '#', start: 'New page',
    header: 'Book title', pages: 'Top right'
  };
  const defaults = {
    standard,
    reading: { ...standard, font: 'Georgia', spacing: '1.5', indent: '0.25', separator: '* * *',
      margin: '0.75', header: 'None', pages: 'Bottom center' },
    ebook: { heading: 'Centered', separator: '⁂', gap: '0.5' }
  };
  const builtins = [
    { id: 'standard', name: 'Standard Manuscript', base: 'standard' },
    { id: 'reading', name: 'Reading Copy', base: 'reading' },
    { id: 'ebook', name: 'Reflowable Ebook', base: 'ebook' }
  ];
  const fields = base => base === 'ebook' ? ebook : print;

  function layout(base, values) {
    if (!Object.hasOwn(defaults, base)) throw Error('Unknown preset');
    const result = { base };
    for (const [key, [, choices]] of Object.entries(fields(base))) {
      result[key] = choices.includes(values?.[key]) ? values[key] : defaults[base][key];
    }
    return result;
  }

  function custom(id, name, style) {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (!clean || clean.length > 64) throw Error('Use a preset name of 1 to 64 characters.');
    if (typeof id !== 'string' || !/^custom-[a-z0-9-]+$/.test(id)) throw Error('Invalid preset ID');
    return { id, name: clean, base: style.base, style: layout(style.base, style) };
  }

  function library(records) {
    const list = [...builtins];
    if (Array.isArray(records)) {
      for (const entry of records) {
        try {
          const item = custom(entry.id, entry.name, entry.style);
          if (!list.some(p => p.id === item.id || p.name.toLowerCase() === item.name.toLowerCase())) list.push(item);
        } catch { /* Ignore only the damaged entry. */ }
      }
    }
    return list;
  }
  const api = { layout, custom, library, fields };
  if (typeof module !== 'undefined') module.exports = api;
  else window.emw.presets = api;
})();
