'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./helpers/load');

// Every shader exists twice: the .wgsl/.frag file for editors, and a .js
// wrapper that file:// pages can load. Nothing builds one from the other, so
// make sure an edit reached both.
const strip = (s) => s.replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();

for (const dir of ['wgsl', 'glsl']) {
  const folder = path.join(ROOT, 'shaders', dir);
  for (const file of fs.readdirSync(folder).filter((f) => !f.endsWith('.js'))) {
    test(`${dir}/${file} matches its .js wrapper`, () => {
      const w = {};
      new Function('window', fs.readFileSync(path.join(folder, file + '.js'), 'utf8'))(w);
      const [text] = Object.values(w.PS_SHADER);
      assert.equal(strip(text), strip(fs.readFileSync(path.join(folder, file), 'utf8')));
    });
  }
}
