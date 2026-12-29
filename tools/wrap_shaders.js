/* =============================================================================
 * tools/wrap_shaders.js — regenerate the .js wrapper next to every shader.
 *
 *   node tools/wrap_shaders.js
 *
 * Pages opened from file:// cannot fetch() a .wgsl or .frag file, so each one
 * has a sibling that assigns its text to window.PS_SHADER.<name> (GLSL names
 * end in _glsl). Edit the shader, run this, commit both. A test checks that
 * they match.
 * =========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..', 'shaders');

for (const dir of ['wgsl', 'glsl']) {
  for (const file of fs.readdirSync(path.join(ROOT, dir)).filter((f) => !f.endsWith('.js'))) {
    let text = fs.readFileSync(path.join(ROOT, dir, file), 'utf8');
    // "#version" must be the very first line of a GLSL shader, so move any
    // comment that sits above it out of the way.
    const v = text.indexOf('#version');
    if (v > 0) text = text.slice(v);
    if (/[`\\]|\$\{/.test(text)) throw new Error(file + ': backticks, backslashes and ${ would break the wrapper');
    const name = path.basename(file).replace(/\.\w+$/, '') + (dir === 'glsl' ? '_glsl' : '');
    fs.writeFileSync(path.join(ROOT, dir, file + '.js'),
      `/* Generated from ${file} by tools/wrap_shaders.js; edit that file instead. */\n`
      + `window.PS_SHADER = window.PS_SHADER || {};\nwindow.PS_SHADER.${name} = \`${text}\`;\n`);
    console.log('wrote', dir + '/' + file + '.js');
  }
}
