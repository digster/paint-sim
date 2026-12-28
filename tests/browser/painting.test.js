'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, launch, open, mark, diff, drag } = require('../helpers/browser');

const PAINTABLE = [
  ['chapters/05-paper-and-brush.html', '#c'], ['chapters/06-wet-on-dry.html', '#c'],
  ['chapters/07-capillary-wet-on-wet.html', '#c'], ['chapters/08-fluid-flow.html', '#c'],
  ['chapters/09-edge-darkening-granulation.html', '#c'], ['chapters/10-backruns.html', '#c'],
  ['chapters/11-webgl-transition.html', '#cpu'], ['chapters/11-webgl-transition.html', '#gpu'],
  ['chapters/12-paint-app.html', '#c'], ['advanced/12-realistic-paint-app.html', '#c']
];

test('painting', { skip: SKIP, concurrency: 2 }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  await Promise.all(PAINTABLE.map(([file, sel]) => t.test(`${file} ${sel}`, async () => {
    const page = await open(browser, file);
    await mark(page, sel);
    await drag(page, sel, [0.25, 0.2], [0.25, 0.2], 0);
    await page.waitForTimeout(150);
    const click = await diff(page, sel);
    assert.ok(click.changed > 40, `a click must leave paint (changed ${click.changed})`);
    // Paint must appear where the pointer was, not mirrored.
    assert.ok(Math.abs(click.cx - 0.25) < 0.06 && Math.abs(click.cy - 0.2) < 0.08,
      `paint at (${click.cx.toFixed(2)}, ${click.cy.toFixed(2)}), pointer at (0.25, 0.20)`);

    // Slow stroke: every event is shorter than one stamp spacing.
    await mark(page, sel);
    await drag(page, sel, [0.3, 0.7], [0.6, 0.7], 60);
    await page.waitForTimeout(150);
    const slow = await diff(page, sel);
    assert.ok(slow.changed > 5 * click.changed / 2, `slow stroke changed only ${slow.changed}`);
    assert.deepEqual(page.problems, []);
    await page.close();
  })));
});
