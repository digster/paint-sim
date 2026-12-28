'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FOUNDATION, load, sum } = require('./helpers/load');
const { makeScene, run, ring } = require('./helpers/scene');

const PS = load(FOUNDATION);
const W = 160, H = 120;
const min = (f) => f.reduce((a, b) => Math.min(a, b), Infinity);
const blob = (s, pt, o) => PS.brush.stroke({ water: s.state.water, deposit: s.suspended, w: W, h: H },
  [pt], Object.assign({ radius: 20, hardness: 0.25, water: 1.2, pigment: 0.6 }, o));

for (const [name, tiltX, tiltY, viscosity] of [
  ['flat page', 0, 0, 0.25], ['gentle tilt', 0, 0.08, 0.25], ['steep, runny', 0.25, 0.25, 0.02]
]) {
  test(`fluid.step neither creates nor destroys water: ${name}`, () => {
    const s = makeScene(PS, W, H);
    blob(s, { x: 80, y: 60 });
    const before = sum(s.state.water);
    for (let f = 0; f < 600; f++) PS.fluid.step(s.state, { dt: 1 / 60, viscosity, tiltX, tiltY });
    assert.ok(Math.abs(sum(s.state.water) / before - 1) < 1e-3, `ratio ${sum(s.state.water) / before}`);
    assert.ok(min(s.state.water) >= 0);
    assert.ok(s.state.u.every(Number.isFinite));
  });
}

test('water runs downhill and stops at the bottom edge', () => {
  const s = makeScene(PS, W, H);
  blob(s, { x: 80, y: 40 });
  const centroid = () => {
    let m = 0, c = 0;
    s.state.water.forEach((v, i) => { m += v; c += v * Math.floor(i / W); });
    return c / m;
  };
  const y0 = centroid();
  for (let f = 0; f < 300; f++) PS.fluid.step(s.state, { dt: 1 / 60, viscosity: 0.2, tiltY: 0.15 });
  assert.ok(centroid() > y0 + 8, `moved ${centroid() - y0}`);
});

test('the full pipeline conserves pigment', () => {
  for (const edge of [0, 6, 20]) {
    const s = makeScene(PS, W, H, { type: 'rough', seed: 5 });
    blob(s, { x: 80, y: 60 });
    const before = sum(s.suspended);
    run(PS, s, 8, { edge, granulation: 1.4, lift: 0.3, tiltY: 0.05 });
    const after = sum(s.suspended) + sum(s.deposited);
    assert.ok(Math.abs(after / before - 1) < 2e-3, `edge ${edge}: ratio ${after / before}`);
    assert.ok(min(s.suspended) >= 0 && min(s.deposited) >= 0, 'no negative pigment');
  }
});

test('a stroke dries with a rim darker than its middle; without migration it does not', () => {
  const rimToCentre = (edge) => {
    const s = makeScene(PS, W, H, { type: 'hot-press', seed: 5 });
    PS.brush.stroke({ water: s.state.water, deposit: s.suspended, w: W, h: H },
      [{ x: 30, y: 60 }, { x: 130, y: 60 }], { radius: 12, hardness: 0.25, water: 0.55, pigment: 0.3 });
    run(PS, s, 14, { edge });
    // Average along the stroke, as a function of the distance from its axis.
    const at = (r) => {
      let q = 0;
      for (let x = 60; x < 100; x++) q += s.deposited[(60 + r) * W + x] + s.deposited[(60 - r) * W + x];
      return q / 80;
    };
    let rim = 0;
    for (let r = 6; r < 20; r++) rim = Math.max(rim, at(r));
    return rim / at(0);
  };
  const on = rimToCentre(6), off = rimToCentre(0);
  assert.ok(on > 1.2, `with migration ${on}`);
  assert.ok(on < 4, `the default should look like a rim, not an outline drawing: ${on}`);
  assert.ok(off < 1.1, `without ${off}`);
});

test('granulating pigment gathers in paper valleys', () => {
  const s = makeScene(PS, W, H, { type: 'rough', seed: 5 });
  s.suspended.fill(0.5); s.state.water.fill(0.5);
  for (let f = 0; f < 60; f++) {
    PS.pigmentLayer.settle(s.suspended, s.deposited, s.state.water, 1 / 60, 1, 1, s.paper.height, 1.4);
  }
  let valley = 0, nv = 0, peak = 0, np = 0;
  s.paper.height.forEach((v, i) => {
    if (v < 0.3) { valley += s.deposited[i]; nv++; } else if (v > 0.7) { peak += s.deposited[i]; np++; }
  });
  assert.ok(valley / nv > 2 * (peak / np));
  assert.ok(min(s.deposited) >= 0);
});

test('paint feathers on wet paper and holds its edge on dry paper', () => {
  const reach = (prewet) => {
    const s = makeScene(PS, W, H);
    if (prewet) s.state.water.fill(0.5);
    blob(s, { x: 80, y: 60 }, { radius: 12, water: 0.5 });
    const st = s.state;
    for (let f = 0; f < 300; f++) {
      PS.capillary.step(s.suspended, s.tmp, s.paper.absorbency, W, H, 1 / 60, 3.6, st.water);
      s.suspended.set(s.tmp);
      PS.capillary.step(st.water, s.tmp, s.paper.absorbency, W, H, 1 / 60, 4.5);
      st.water.set(s.tmp);
    }
    let r2 = 0;
    s.suspended.forEach((v, i) => { r2 += v * ((i % W - 80) ** 2 + (Math.floor(i / W) - 60) ** 2); });
    return Math.sqrt(r2 / sum(s.suspended));
  };
  const wet = reach(true), dry = reach(false);
  assert.ok(wet > 1.15 * dry, `wet ${wet} dry ${dry}`);
});

test('a drop of clean water in a drying wash opens a backrun', () => {
  const profile = (drop) => {
    const s = makeScene(PS, W, H, { type: 'cold-press', seed: 31 });
    const o = { cap: 3, evap: 0.08, settle: 0.7, density: 1.5, edge: 4.5, lift: 0.6 };
    blob(s, { x: 80, y: 60 }, { radius: 34, water: 0.9 });
    run(PS, s, 5, o);
    if (drop) blob(s, { x: 80, y: 60 }, { radius: 11, water: 0.9, pigment: 0 });
    run(PS, s, 20, o);
    return { centre: ring(s.deposited, W, H, 80, 60, 0, 7), bloom: ring(s.deposited, W, H, 80, 60, 14, 24) };
  };
  const plain = profile(false), backrun = profile(true);
  assert.ok(backrun.centre < 0.8 * plain.centre, `centre ${backrun.centre} vs ${plain.centre}`);
  assert.ok(backrun.bloom / backrun.centre > 1.25 * (plain.bloom / plain.centre));
});
