'use strict';
const path = require('node:path');
const { fileURLToPath } = require('node:url');

// Desktop launchers may pass local file URLs, or paths relative to the second
// process's working directory. Never interpret command-line options as books.
function packagePaths(args, cwd) {
  const paths = new Set();
  for (let value of args) {
    if (typeof value !== 'string' || !value || value.startsWith('-') || value.includes('\0')) continue;
    if (/^file:/i.test(value)) {
      try {
        const url = new URL(value);
        if (url.hostname || url.search || url.hash) continue;
        value = fileURLToPath(url);
      } catch { continue; }
    } else if (!path.isAbsolute(value) && /^[a-z][a-z0-9+.-]*:/i.test(value)) continue;
    const full = path.resolve(cwd, value);
    if (path.extname(full).toLowerCase() === '.mwt') paths.add(full);
  }
  return [...paths];
}

// Keep paths in main. Home asks for one validated book at a time, including
// anything delivered before the preload bridge or a replacement window existed.
function createQueue() {
  const pending = new Set();
  return {
    push(paths) { for (const p of paths) pending.add(p); },
    async next(resolve) {
      const file = pending.values().next().value;
      if (!file) return null;
      pending.delete(file);
      return resolve(file);
    }
  };
}

function listen(app, args, focus) {
  const queue = createQueue();
  const initial = packagePaths(args, process.cwd());
  if (!app.requestSingleInstanceLock({ packages: initial })) {
    app.quit();
    return null;
  }
  queue.push(initial);
  app.on('open-file', (event, file) => {
    event.preventDefault();
    queue.push(packagePaths([file], process.cwd()));
    focus();
  });
  app.on('second-instance', (_event, argv, cwd, data) => {
    queue.push(packagePaths(Array.isArray(data?.packages) ? data.packages : argv.slice(1), cwd));
    focus();
  });
  return queue;
}

module.exports = { packagePaths, createQueue, listen };
