'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../helpers/load');
const { SKIP, launch, open, mark, diff, drag } = require('../helpers/browser');

const PAGES = ['index.html'].concat(...['chapters', 'advanced'].map((d) =>
  fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.html')).map((f) => `${d}/${f}`)));

test('interface', { skip: SKIP, concurrency: 3 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());

  const jobs = PAGES.map((file) => t.test(`${file}: labelled controls, fits a phone`, async () => {
    const page = await open(browser, file, { width: 390, height: 844 });
    const r = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      mainTop: document.querySelector('main').getBoundingClientRect().top + scrollY,
      unlabelled: [...document.querySelectorAll('.demo input, .demo select')].filter((e) => !e.labels.length).length,
      silentCanvas: [...document.querySelectorAll('canvas')].filter((c) => !c.getAttribute('aria-label')).length,
      current: document.querySelectorAll('[aria-current="page"]').length
    }));
    assert.ok(r.overflow <= 0, `page is ${r.overflow}px too wide`);
    assert.ok(r.mainTop < 120, `content starts at ${r.mainTop}px`);
    assert.deepEqual([r.unlabelled, r.silentCanvas, r.current], [0, 0, 1]);
    await page.close();
  }));

  jobs.push(t.test('the phone menu opens', async () => {
    const page = await open(browser, 'index.html', { width: 390, height: 844 });
    const link = page.locator('#sidebar a', { hasText: 'Fluid flow' });
    assert.equal(await link.isVisible(), false);
    await page.locator('.menu-toggle').click();
    assert.equal(await link.isVisible(), true);
    await page.close();
  }));

  jobs.push(t.test('swatches work from the keyboard', async () => {
    const page = await open(browser, 'chapters/12-paint-app.html');
    await page.locator('.swatch.selected').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('.swatch-name').first().textContent(), 'pigment: Ultramarine Blue');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-checked')), 'true');
    await page.close();
  }));

  for (const file of ['chapters/12-paint-app.html', 'advanced/12-realistic-paint-app.html']) {
    jobs.push(t.test(`${file}: controls beside the canvas, undo, redo, shortcuts, save`, async () => {
      const page = await open(browser, file);
      const box = (s) => page.locator(s).boundingBox();
      assert.ok((await box('#ctrls')).x >= (await box('#c')).x + (await box('#c')).width - 1);

      await mark(page, '#c');
      await drag(page, '#c', [0.2, 0.5], [0.6, 0.5], 8);
      await page.waitForTimeout(150);
      const painted = (await diff(page, '#c')).changed;
      assert.ok(painted > 500);
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(150);
      assert.ok((await diff(page, '#c')).changed < 20, 'undo restores the blank page');
      await page.keyboard.press('Control+Shift+z');
      await page.waitForTimeout(150);
      assert.ok((await diff(page, '#c')).changed > 0.5 * painted, 'redo brings the stroke back');

      await page.keyboard.press('1');
      assert.match(await page.locator('.swatch-name').first().textContent(), /Hansa Yellow/);
      const [download] = await Promise.all([page.waitForEvent('download'),
        page.getByRole('button', { name: /save/ }).click()]);
      const png = fs.readFileSync(await download.path());
      const canvas = file.startsWith('advanced') ? [224 * 4, 168 * 4, 16] : [320 * 4, 240 * 4, 8];
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[24]], canvas);
      assert.deepEqual(page.problems, []);
      await page.close();
    }));
  }
  await Promise.all(jobs);
});
