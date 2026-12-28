/* =============================================================================
 * tests/helpers/load.js — load the project's classic scripts into Node.
 *
 * lib/ files are plain <script src> files that attach to window.PS. We run
 * them with vm.runInThisContext, NOT inside a separate vm context: in a
 * separate context every global lookup (Math.max, ...) goes through an
 * interceptor, which is slow enough to make the physics tests crawl and any
 * timing meaningless.
 * =========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..', '..');
const loaded = new Set();

globalThis.window = globalThis;
globalThis.requestAnimationFrame = globalThis.requestAnimationFrame || function () { return 0; };

// Dependency-ordered groups, so a test only names the feature it needs.
const FOUNDATION = [
  'lib/core.js', 'lib/color.js', 'lib/km.js', 'lib/pigments.js', 'lib/grid.js',
  'lib/paper.js', 'lib/brush.js', 'lib/render.js', 'lib/pigment_layer.js',
  'lib/capillary.js', 'lib/fluid.js'
];
const SPECTRAL = [
  'assets/cie1931_cmf.json.js', 'assets/spectral_pigments.json.js',
  'lib/advanced/spectral.js', 'lib/advanced/spectral_km.js'
];

function load(files) {
  for (const f of files) {
    if (loaded.has(f)) continue;
    vm.runInThisContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), { filename: f });
    loaded.add(f);
  }
  return globalThis.PS;
}

function sum(field) {
  let s = 0;
  for (let i = 0; i < field.length; i++) s += field[i];
  return s;
}

module.exports = { ROOT, FOUNDATION, SPECTRAL, load, sum };
