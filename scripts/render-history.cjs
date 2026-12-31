'use strict';
const assert = require('node:assert/strict');
const history = require('../src/history');

async function render(graphOnly) {
  const { editor, store, showView } = window.emw;
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const root = document.querySelector('#editor');
  const manuscript = ('<p>' + 'word '.repeat(100) + '</p>').repeat(5000);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const images = Array.from({ length: 100 }, (_, i) => {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgb(' + i + ',70,80)';
    ctx.fillRect(0, 0, 64, 64);
    return '<img src="' + canvas.toDataURL() + '">';
  }).join('');
  const timings = {};
  if (!graphOnly) {
    for (const [key, html] of [['manuscript', manuscript], ['images', '<p>' + images.repeat(100) + '</p>']]) {
      const start = performance.now();
      editor.load(html);
      const pictures = [...root.querySelectorAll('img')];
      if (key === 'images' && pictures.length !== 10000) throw Error('Missing pictures: ' + pictures.length);
      if (key === 'manuscript' && root.textContent.split('word').length !== 500001) throw Error('Missing words');
      await Promise.all(pictures.map(img => img.decode()));
      if (!root.scrollHeight) throw Error('No editor layout');
      await frame();
      await frame();
      timings[key] = Math.round(performance.now() - start);
    }
    editor.load('');
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      await window.api.writeChapter('scene1', '<p>Revision ' + i + images + '</p>', []);
    }
    timings.save100 = Math.round(performance.now() - start);
  }
  const create = window.emw.graphLayout.create;
  let tickTime = 0;
  window.emw.graphLayout.create = (...args) => {
    const layout = create(...args);
    const tick = layout.tick;
    layout.tick = () => {
      const t = performance.now();
      tick();
      tickTime += performance.now() - t;
    };
    return layout;
  };
  const list = (n, fn) => Array.from({length:n}, (_, i) => fn(i));
  store.load({
    schema: 2, title: 'Graph benchmark',
    characters: list(5000, i => ({ id:'a'+i, name:'Name '+i })),
    chapters: list(1000, i => ({ id:'c'+i, scenes:list(10, j => ({
      id:'s'+i+'-'+j, characters: list(3, k => 'a'+((i*10+j+k)%5000))
    })) }))
  });
  const entered = performance.now();
  let work = 0;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = cb => raf(t => {
    const start = performance.now();
    cb(t);
    work += performance.now()-start;
  });
  const errors = [];
  window.addEventListener('error', e => errors.push(e.message));
  showView('graph');
  await frame();
  await frame();
  const graph = document.querySelector('.gv-canvas');
  const painted = () => graph.clientWidth && graph.getContext('2d').getImageData(0,0,graph.width,graph.height).data.some(Boolean);
  for (let i = 0; i < 5 && !painted(); i++) await frame();
  if (!painted() || errors.length) throw Error('Graph ' + [graph.width,graph.height,graph.clientWidth,errors,document.body.innerText.slice(-280)]);
  timings.graph = Math.round(performance.now()-entered);
  const tick = performance.now();
  tickTime = 0;
  work = 0;
  for (let i=0; i<5; i++) {
    window.emw.actions.graphFit();
    await frame();
    graph.getContext('2d').getImageData(0,0,1,1);
  }
  timings.layoutMean = Math.round(tickTime/5);
  timings.callbackMean = Math.round(work/5);
  timings.frameMean = Math.round((performance.now()-tick)/5);
  const rect = graph.getBoundingClientRect();
  const hoverStart = performance.now();
  graph.dispatchEvent(new PointerEvent('pointermove', {
    clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 - 15
  }));
  await frame();
  if (!graph.classList.contains('over') || !painted() || errors.length) throw Error('Overview hover failed: ' + errors);
  timings.hover = Math.round(performance.now() - hoverStart);
  showView('manuscript');
  return timings;
}
module.exports = async (win, dir, lib) => {
  const graphOnly = process.env.ENWRITER_GRAPH_ONLY === '1';
  const times = await win.webContents.executeJavaScript('(' + render.toString() + ')(' + graphOnly + ')');
  await lib.closeHistory();
  if (graphOnly) return console.log(times);
  const start = performance.now();
  const log = await history.readAll(dir);
  times.replay = Math.round(performance.now()-start);
  assert.deepEqual(log.problems, []);
  assert.equal(log.texts.get('scene1'), 'Revision 99');
  assert.ok(log.records.length >= 100);
  console.log('Electron benchmark (ms)', times);
};
