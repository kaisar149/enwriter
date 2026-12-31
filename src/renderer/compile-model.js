'use strict';
(() => {
  const { words, textOfHtml } = typeof module !== 'undefined' ? require('./history/text') : window.emw.historyText;
  const presets = typeof module !== 'undefined' ? require('./presets') : window.emw.presets;

  // Persist ordering separately from inclusion. A saved excerpt never silently
  // acquires new scenes. An untouched whole-book selection follows the draft.
  function selection(book, saved = {}) {
    const chosen = Array.isArray(saved.included) ? new Set(saved.included) : null;
    const missing = new Set(chosen);
    const rank = new Map((Array.isArray(saved.order) ? saved.order : []).map((id, i) => [id, i]));
    function order(rows) {
      return rows.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
    }
    const chapters = order(book.chapters.map(ch => ({
      id: ch.id, title: ch.title || 'Untitled chapter', dropcap: !!ch.dropcap?.on,
      scenes: order(ch.scenes.map(s => {
        missing.delete(s.id);
        return { id: s.id, title: s.title || 'Untitled scene', included: !chosen || chosen.has(s.id) };
      }))
    })));
    return { chapters, missing: [...missing] };
  }

  async function compile(chapters, options, read, signal, progress = () => {}) {
    const total = chapters.reduce((n, ch) => n + ch.scenes.filter(s => s.included).length, 0);
    if (!total) throw Error('Select at least one scene.');
    const result = { chapters: [], words: 0, warnings: [], separator: options.separator,
      title: options.title, front: options.front, back: options.back };
    if (options.layout) {
      result.layout = presets.layout(options.layout.base, options.layout);
      result.separator = result.layout.separator;
    }
    let done = 0;
    for (const ch of chapters) {
      const scenes = [];
      for (const s of ch.scenes) {
        if (!s.included) continue;
        signal.throwIfAborted();
        const html = await read(s.id);
        signal.throwIfAborted();
        const text = textOfHtml(html);
        const count = words(text);
        const label = ch.title + ' / ' + s.title;
        if (!count) result.warnings.push(label + ' has no text.');
        if (/<img\b/i.test(html)) result.warnings.push(label + ' contains images omitted from the text proof.');
        if (/<(?:b|strong|em|i|a|u|span|font|mark|h[1-6]|blockquote|ul|ol|s|code|sub|sup|pre|del|strike|hr)\b|\bstyle=/i.test(html))
          result.warnings.push(label + ' uses formatting or links shown as plain text in the proof.');
        scenes.push({ id: s.id, html, text, words: count });
        result.words += count;
        progress(++done, total);
      }
      if (!scenes.length) continue;
      const number = options.number ? 'Chapter ' + (result.chapters.length + 1) : '';
      const heading = [number, options.titles ? ch.title : ''].filter(Boolean).join(' — ');
      if (ch.dropcap) result.warnings.push(ch.title + ' uses a drop cap shown as ordinary text.');
      result.chapters.push({ id: ch.id, heading, scenes });
    }
    if (!result.words) throw Error('Selected scenes contain no text. Include a scene with manuscript text.');
    return result;
  }

  function proof(model) {
    const parts = model.chapters.map(ch => {
      const body = ch.scenes.map(s => s.text).filter(Boolean).join('\n\n' + model.separator + '\n\n');
      return [ch.heading, body].filter(Boolean).join('\n\n');
    });
    return [model.title, model.front, ...parts, model.back].filter(Boolean).join('\n\n');
  }
  const api = { selection, compile, proof };
  if (typeof module !== 'undefined') module.exports = api;
  else window.emw.compilation = api;
})();
