'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../helpers/load');
const { SKIP, launch, open, mark, diff, drag } = require('../helpers/browser');

const PAGES = ['index.html'].concat(...['chapters', 'advanced'].map((d) =>
  fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.html')).map((f) => `${d}/${f}`)));

test('every page loads cleanly and its demo starts', { skip: SKIP, concurrency: 3 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  await Promise.all(PAGES.map((file) => t.test(file, async () => {
    const page = await open(browser, file);
    assert.deepEqual(page.problems, []);
    // source_view.js reports demo crashes in the panel header.
    const headers = await page.locator('.demo-source-panel-header').allTextContents();
    assert.ok(headers.every((h) => !/error/i.test(h)), headers.join());
    await page.close();
  })));
});

for (const [file, what] of [['advanced/08-paper-coupled-transport.html', 'ink'], ['advanced/01-gpu-primer.html', 'heat']]) {
  test(`${file} on WebGL2: ${what} shows up under the pointer`, { skip: SKIP }, async () => {
    const browser = await launch();
    try {
      const page = await open(browser, file);
      assert.match(await page.locator('#hud').textContent(), /webgl2/);
      await mark(page, '#c');
      await drag(page, '#c', [0.25, 0.2], [0.25, 0.2], 0, 500);
      const d = await diff(page, '#c');
      assert.ok(d.changed > 40, `changed ${d.changed}`);
      assert.ok(Math.abs(d.cx - 0.25) < 0.06 && Math.abs(d.cy - 0.2) < 0.06, `${what} at ${d.cx}, ${d.cy}`);
    } finally { await browser.close(); }
  });

  test(`${file} on WebGPU: runs without errors`, { skip: SKIP }, async (t) => {
    const browser = await launch({ webgpu: true });
    try {
      const page = await open(browser, file);
      if (!/webgpu/.test(await page.locator('#hud').textContent())) { t.skip('no WebGPU adapter'); return; }
      await drag(page, '#c', [0.25, 0.2], [0.4, 0.3], 5, 300);
      assert.deepEqual(page.problems, []);
    } finally { await browser.close(); }
  });
}
