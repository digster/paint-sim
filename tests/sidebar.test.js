'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ROOT } = require('./helpers/load');

/** Load core + sidebar as the browser would for a page at `pageUrl` and collect every href. */
function linksFrom(pageUrl, scriptUrl) {
  const hrefs = [];
  const element = () => {
    const el = { style: {}, dataset: {}, children: [], appendChild(c) { this.children.push(c); return c; },
      setAttribute() {}, addEventListener() {}, set innerHTML(v) { this.children.length = 0; } };
    Object.defineProperty(el, 'href', { set(v) { hrefs.push(new URL(v, pageUrl).href); } });
    return el;
  };
  const w = { console, URL, location: new URL(pageUrl), document: {
    currentScript: { src: scriptUrl }, getElementById: element, createElement: element,
    createTextNode: () => ({}), querySelector: element } };
  w.window = w;
  const ctx = vm.createContext(w);
  for (const f of ['lib/core.js', 'lib/sidebar.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  w.PS.sidebar.inject('index');
  return hrefs;
}

// The project must work wherever it is copied, whatever the folder is called.
for (const root of [
  'file:///Users/me/paint-sim/', 'file:///Users/me/Downloads/paint-sim-main/',
  'file:///Users/me/Downloads/paint-sim%20(1)/', 'file:///C:/Users/me/watercolour/',
  'file:///Users/me/paint-sim/v2/', 'https://example.test/', 'https://example.test/paint-sim/'
]) {
  test(`sidebar links resolve from ${root}`, () => {
    for (const page of ['index.html', 'chapters/05-paper-and-brush.html', 'advanced/index.html']) {
      const links = linksFrom(root + page, root + 'lib/sidebar.js');
      assert.ok(links.includes(root + 'chapters/01-intro.html'), `${page} -> ${links[2]}`);
      assert.ok(links.every((l) => l.startsWith(root)), 'no link may escape the project root');
    }
  });
}
