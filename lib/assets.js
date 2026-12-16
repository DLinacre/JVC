'use strict';
/**
 * Read bundled files (public/*, remote-map.json) either from disk or, when running as a Node
 * single executable, from the assets embedded by scripts/build-exe.js.
 */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, seaModule } = require('./paths');

function normalise(rel) {
  return rel.replace(/\\/g, '/').replace(/^\/+/, '');
}

/** @returns {Buffer|null} */
function read(rel) {
  rel = normalise(rel);
  const sea = seaModule();
  if (sea) {
    try {
      return Buffer.from(sea.getRawAsset(rel));
    } catch {
      return null;
    }
  }
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT)) return null;
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

function readText(rel) {
  const b = read(rel);
  return b ? b.toString('utf8') : null;
}

function exists(rel) {
  rel = normalise(rel);
  const sea = seaModule();
  if (sea) {
    try {
      sea.getRawAsset(rel);
      return true;
    } catch {
      return false;
    }
  }
  const file = path.normalize(path.join(ROOT, rel));
  return file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isFile();
}

module.exports = { read, readText, exists };
