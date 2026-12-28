'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, launch, open, drag } = require('../helpers/browser');

test('runtime behaviour', { skip: SKIP }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());

  /** Frames drawn during `ms`, counted by wrapping the 2D canvas upload. */
  const frames = (page, ms) => page.evaluate((wait) => new Promise((resolve) => {
    const proto = CanvasRenderingContext2D.prototype, original = proto.putImageData;
    let n = 0;
    proto.putImageData = function () { n++; return original.apply(this, arguments); };
    setTimeout(() => { proto.putImageData = original; resolve(n); }, wait);
  }), ms);

  await t.test('an untouched page sleeps, paint wakes it, scrolling away pauses it', async () => {
    const page = await open(browser, 'chapters/06-wet-on-dry.html', { width: 1280, height: 500 });
    await page.locator('#c').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    assert.equal(await frames(page, 400), 0);
    await drag(page, '#c', [0.3, 0.3], [0.6, 0.3], 5);
    assert.ok(await frames(page, 400) > 5);
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(200);
    assert.equal(await frames(page, 300), 0);
    await page.close();
  });

  await t.test('concurrent callers share one backend probe', async () => {
    const page = await open(browser, 'advanced/index.html');
    assert.ok(await page.evaluate(() => PS.advanced.selectBackend() === PS.advanced.selectBackend()));
    await page.close();
  });

  await t.test('a demo that fails later still reports it', async () => {
    const page = await open(browser, 'chapters/01-intro.html');
    const text = await page.evaluate(async () => {
      const s = document.createElement('script');
      s.type = 'text/plain'; s.id = 'late'; s.textContent = 'return Promise.reject(new Error("late failure"));';
      const panel = document.createElement('div');
      document.body.append(s, panel);
      PS.sourceView.mount({ scriptId: 'late', panelEl: panel, ctx: {} });
      await new Promise((r) => setTimeout(r, 50));
      return panel.textContent;
    });
    assert.match(text, /runtime error\] late failure/);
    await page.close();
  });
});
