'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, launch, open } = require('../helpers/browser');

test('the spectral shader paints the same picture as the CPU reference', { skip: SKIP }, async () => {
  const browser = await launch();
  try {
    const page = await open(browser, 'advanced/12-realistic-paint-app.html');
    const results = await page.evaluate(() => {
      const PS = window.PS, w = 48, h = 32, g = () => PS.grid.create(w, h);
      const paper = PS.paper.generate(w, h, { type: 'cold-press', seed: 3 }), water = g();
      const pigments = PS.spectralKm.LIST;
      const layers = pigments.map((p) => ({ pigment: p, suspended: g(), deposited: g() }));
      // Overlapping washes using pigments from both mass textures, thin to very thick.
      const blob = (l, x, y, m) => PS.brush.stamp({ water, deposit: layers[l].deposited, w, h },
        { x, y, radius: 12, hardness: 0.2, water: 0.3, pigment: m });
      blob(0, 14, 12, 2); blob(3, 22, 14, 1); blob(5, 32, 20, 60); blob(7, 36, 12, 4);
      const read = (r, look) => {
        r.draw({ layers, water, paper }, look);
        const o = document.createElement('canvas'); o.width = w; o.height = h;
        const x = o.getContext('2d'); x.drawImage(r.canvas, 0, 0);
        return x.getImageData(0, 0, w, h).data;
      };
      const make = (cpu) => {
        const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
        return Object.assign(PS.spectralRender.create(canvas, { w, h, pigments, cpu }), { canvas });
      };
      const gpu = make(false), cpu = make(true), out = [gpu.backend, cpu.backend];
      for (const look of [{ tonemap: 'linear', exposure: 1 }, { tonemap: 'reinhard', exposure: 3 }, { tonemap: 'aces', exposure: 2 }]) {
        const a = read(gpu, look), b = read(cpu, look);
        let worst = 0;
        for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
        out.push(worst);
      }
      return out;
    });
    assert.deepEqual(results.slice(0, 2), ['webgl2', 'cpu']);
    results.slice(2).forEach((worst, i) => assert.ok(worst <= 2, `tonemap ${i}: off by ${worst} levels`));
  } finally { await browser.close(); }
});
