'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const lib = require('../src/library');
const { writeAtomic } = require('../src/files');

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'enw-'));
  const app = { getPath: (k) => path.join(root, k), getVersion: () => '0.8.3' };
  await fs.mkdir(path.join(root, 'userData'), { recursive: true });
  // A fresh instance is a fresh launch of the app.
  const launch = (dialog = {}) => {
    const h = {};
    const l = lib.create({ app, shell: { trashItem: async (p) => fs.rm(p, { recursive: true }) }, dialog, writeAtomic });
    l.register({ handle: (n, f) => { h[n] = async (...a) => f(null, ...a); }, on() {} });
    h.lib = l;
    return h;
  };
  return { root, launch, libDir: path.join(root, 'documents', 'enWriter'), settings: path.join(root, 'userData', 'settings.json') };
}
// Call only after matching the specific known failure, never around fixture setup.
function knownIssue(t, issue) {
  if (process.env.ENWRITER_STRICT !== '1') t.todo(issue);
}
module.exports = { setup, knownIssue };
