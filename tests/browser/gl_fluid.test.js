'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, launch, open } = require('../helpers/browser');

/** In-page: run the same painting on both backends and compare every field. */
function compare({ seconds, q, masked }) {
  const PS = window.PS, w = 80, h = 60, g = () => PS.grid.create(w, h), dt = 1 / 60;
  const paper = PS.paper.generate(w, h, { type: 'rough', seed: 4 });
  const { gl, quadVAO } = PS.gl.init(document.createElement('canvas'));
  let mask = null;
  if (masked) { mask = g().fill(1); for (let y = 0; y < h; y++) for (let x = 44; x < 48; x++) mask[y * w + x] = 0; }
  const sim = PS.gl.fluid.create(gl, quadVAO, w, h, paper, mask);
  const st = { w, h, water: g(), u: g(), v: g(), scratch: { uTmp: g(), vTmp: g(), wTmp: g() } };
  const sus = g(), dep = g(), tmp = g();
  const path = [{ x: 15, y: 15 }, { x: 60, y: 30 }], brush = { radius: 9, hardness: 0.3, water: 0.4, pigment: 0.3 };
  PS.brush.stroke({ water: st.water, deposit: sus, w, h }, path, brush);
  PS.brush.stroke({ stamp: sim.stamp }, path, brush);
  const total = (f) => f.reduce((a, b) => a + b, 0);
  const pigmentBefore = total(sim.read(sim.pigment, 0));
  for (let f = 0; f < seconds * 60; f++) {
    sim.step(dt, q);
    PS.capillary.step(st.water, tmp, paper.absorbency, w, h, dt, q.capRate); st.water.set(tmp);
    PS.fluid.step(st, { dt, viscosity: q.viscosity, tiltX: q.tiltX, tiltY: q.tiltY });
    PS.pigmentLayer.advect(sus, tmp, st.u, st.v, dt, w, h); sus.set(tmp);
    PS.pigmentLayer.edgeMigrate(sus, tmp, st.water, dt, q.edge, w, h); sus.set(tmp);
    PS.pigmentLayer.lift(sus, dep, st.water, dt, q.lift);
    PS.pigmentLayer.settle(sus, dep, st.water, dt, q.settling, q.density, paper.height, q.granulation);
    PS.capillary.evaporate(st.water, dt, q.evap);
  }
  const G = { water: sim.read(sim.water, 0), sus: sim.read(sim.pigment, 0), dep: sim.read(sim.pigment, 1) };
  const gap = (a, b) => {
    let diff = 0, peak = 0;
    a.forEach((v, i) => { diff = Math.max(diff, Math.abs(v - b[i])); peak = Math.max(peak, Math.abs(b[i])); });
    return diff / peak;
  };
  let beyond = 0;
  if (masked) for (let y = 0; y < h; y++) for (let x = 44; x < 48; x++) beyond += G.water[y * w + x] + G.sus[y * w + x];
  return { water: gap(G.water, st.water), dep: gap(G.dep, dep), beyond,
    pigmentKept: (total(G.sus) + total(G.dep)) / pigmentBefore, glError: gl.getError() };
}

const Q = { capRate: 2, viscosity: 0.4, tiltX: 0, tiltY: 0.08, edge: 4, lift: 0.3, settling: 0.9, evap: 0.08, density: 1.4, granulation: 0.7 };

test('the GPU simulation', { skip: SKIP }, async (t) => {
  const browser = await launch();
  t.after(() => browser.close());
  const page = await open(browser, 'chapters/11-webgl-transition.html');
  await t.test('matches the CPU simulation field by field', async () => {
    const r = await page.evaluate(compare, { seconds: 3, q: Q });
    assert.equal(r.glError, 0);
    assert.ok(r.water < 0.02, `water differs by ${(100 * r.water).toFixed(2)}% of its peak`);
    assert.ok(r.dep < 0.02, `deposited pigment differs by ${(100 * r.dep).toFixed(2)}% of its peak`);
    assert.ok(Math.abs(r.pigmentKept - 1) < 1e-3, `pigment kept: ${r.pigmentKept}`);
  });
  await t.test('keeps masked cells dry and still conserves pigment', async () => {
    const r = await page.evaluate(compare, { seconds: 2, q: Object.assign({}, Q, { tiltX: 0.2, projection: 20 }), masked: true });
    assert.equal(r.beyond, 0);
    assert.ok(Math.abs(r.pigmentKept - 1) < 1e-3, `pigment kept: ${r.pigmentKept}`);
  });
});
