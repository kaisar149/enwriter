'use strict';
// A package is a real directory beneath the chosen library. Check components
// from the top down: realpath alone would accept links back into the package.
const path = require('node:path');
const fs = require('node:fs/promises');
const { constants, lstatSync } = require('node:fs');

function unsafe() {
  return Object.assign(new Error('Unsafe book path. Only ordinary files and folders are allowed, without links or junctions.'), { code: 'UNSAFE_PATH' });
}

function* components(root, target) {
  const rel = path.relative(root, target);
  if (path.isAbsolute(rel) || rel.split(path.sep).includes('..')) throw unsafe();
  yield root;
  let current = root;
  if (rel) for (const name of rel.split(path.sep)) {
    current = path.join(current, name);
    yield current;
  }
}

function validate(st, leaf) {
  if (st.isDirectory() && !st.isSymbolicLink()) return;
  if (leaf && st.isFile() && st.nlink === 1) return;
  throw unsafe();
}

function checkedSync(root, ...parts) {
  const target = path.join(root, ...parts);
  for (const current of components(root, target)) {
    const st = lstatSync(current, { throwIfNoEntry: false });
    if (!st) break;
    validate(st, current === target);
  }
  return target;
}

async function checked(root, ...parts) {
  const target = path.join(root, ...parts);
  for (const current of components(root, target)) {
    const st = await fs.lstat(current).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    if (!st) break; // The remaining path may be created by the caller.
    validate(st, current === target);
  }
  return target;
}

// Check the complete input before recursive copies, including hidden entries.
// Do not rely on a copy's fingerprint to detect links that it doesn't enumerate.
async function checkTree(root, ...parts) {
  const dir = await checked(root, ...parts);
  async function walk(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory()) await walk(path.join(folder, e.name));
      else if (!e.isFile()) throw unsafe();
    }
  }
  await walk(dir);
}

async function copyTree(from, to, { reserved = false } = {}) {
  await checkTree(from);
  if (!reserved) await fs.mkdir(to);
  await checked(to);
  const options = {
    recursive: true, force: false, errorOnExist: true, preserveTimestamps: true,
    filter: async (src) => {
      const st = await fs.lstat(src);
      validate(st, true);
      return true;
    }
  };
  for (const name of await fs.readdir(from)) {
    await fs.cp(path.join(from, name), path.join(to, name), options);
  }
}

// Keep the no-follow flag on the open itself where the platform supports it.
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0);
module.exports = { checked, checkedSync, checkTree, copyTree, unsafe, readFlags };
