/* =============================================================================
 * tests/helpers/browser.js — drive the real pages over file:// in Chromium.
 *
 * Playwright is optional. The project itself has no dependencies, so when
 * Playwright is not installed the browser tests skip instead of failing.
 *
 * Assertions are on canvas PIXELS. A demo can be completely broken (blank GPU
 * canvas, dead clicks) without logging a single console message.
 * =========================================================================== */
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ROOT } = require('./load');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* optional */ }

const SKIP = playwright ? false : 'playwright is not installed';
// Software WebGPU. All of these are needed: with fewer, compute works but the
// device is lost as soon as a page presents a WebGPU canvas.
const WEBGPU_ARGS = ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan',
  '--use-angle=vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface', '--ignore-gpu-blocklist'];

function pageUrl(rel) { return pathToFileURL(path.join(ROOT, rel)).href; }

function launch(opts) {
  return playwright.chromium.launch({ args: opts && opts.webgpu ? WEBGPU_ARGS : [] });
}

/** Runs in the page before any project script. */
function installProbe() {
  const raf = window.requestAnimationFrame.bind(window);
  const jobs = [];
  // A WebGL canvas can only be read in the same task that drew it, so reads
  // are queued and served right after the demo's own frame callback.
  window.requestAnimationFrame = function (cb) {
    return raf(function (now) { cb(now); while (jobs.length) jobs.shift()(); });
  };
  function read(sel) {
    const c = document.querySelector(sel);
    const o = document.createElement('canvas');
    o.width = c.width; o.height = c.height;
    const x = o.getContext('2d', { willReadFrequently: true });
    x.drawImage(c, 0, 0);
    return x.getImageData(0, 0, o.width, o.height);
  }
  window.__probe = {
    base: null,
    // Idle demos sleep, and a WebGL canvas that is not being redrawn reads back
    // empty. An input event wakes the loop. The timer covers demos that draw
    // without a loop at all.
    read: function (sel) {
      document.querySelector(sel).dispatchEvent(new Event('input', { bubbles: true }));
      return new Promise(function (resolve) {
        let done = false;
        const go = function () { if (!done) { done = true; resolve(read(sel)); } };
        jobs.push(go); setTimeout(go, 400);
      });
    }
  };
}

async function open(browser, rel, viewport) {
  const page = await browser.newPage({ viewport: viewport || { width: 1280, height: 1000 } });
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') page.problems.push('console: ' + m.text()); });
  await page.addInitScript(installProbe);
  await page.goto(pageUrl(rel));
  await page.waitForTimeout(500);
  return page;
}

/** Remember how `sel` looks now; diff() compares against it. */
async function mark(page, sel) {
  // Loops pause off screen, so a canvas below the fold would read back empty.
  await page.locator(sel).scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  await page.evaluate(async (s) => { window.__probe.base = await window.__probe.read(s); }, sel);
}

/** Pixels that changed since mark(), and their centroid in 0..1 canvas space. */
function diff(page, sel, threshold) {
  return page.evaluate(async ([s, th]) => {
    const now = await window.__probe.read(s);
    const a = window.__probe.base.data, b = now.data;
    let n = 0, sx = 0, sy = 0;
    for (let i = 0, p = 0; p < b.length; p += 4, i++) {
      const d = Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2]);
      if (d > th) { n++; sx += i % now.width; sy += Math.floor(i / now.width); }
    }
    return { changed: n, cx: n ? sx / n / now.width : -1, cy: n ? sy / n / now.height : -1 };
  }, [sel, threshold || 24]);
}

/** Press at `from` (0..1 canvas space), move to `to` in `steps` events, release. */
async function drag(page, sel, from, to, steps, holdMs) {
  const c = page.locator(sel);
  await c.scrollIntoViewIfNeeded();
  const b = await c.boundingBox();
  const at = (p) => [b.x + p[0] * b.width, b.y + p[1] * b.height];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const k = i / steps;
    await page.mouse.move(...at([from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k]));
  }
  if (holdMs) await page.waitForTimeout(holdMs);
  await page.mouse.up();
}

module.exports = { SKIP, launch, open, mark, diff, drag, pageUrl };
