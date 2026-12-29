'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FOUNDATION, SPECTRAL, load, sum } = require('./helpers/load');
const { ring } = require('./helpers/scene');
const PS = load(FOUNDATION.concat(SPECTRAL, ['lib/advanced/tonemap.js', 'lib/advanced/light.js',
  'lib/advanced/glaze.js', 'lib/advanced/coffee_ring.js']));

// --- glazes -------------------------------------------------------------------
const flat = { height: new Float32Array(4).fill(0.5), baseColor: [0.97, 0.95, 0.9] };
const stack = () => PS.glaze.create(2, 2, PS.spectralKm.LIST, flat);
const id = (name) => PS.spectralKm.LIST.findIndex((p) => p.name === name);
const Y = id('Hansa Yellow'), B = id('Ultramarine Blue'), W = id('Titanium White');
const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

test('glazes: the order of dry layers matters, and stirring forgets it', () => {
  const a = stack(), b = stack();
  PS.glaze.add(a, 0, W, 3, 1); PS.glaze.add(a, 0, B, 0.5, 2);
  PS.glaze.add(b, 0, B, 0.5, 1); PS.glaze.add(b, 0, W, 3, 2);
  assert.ok(dist(PS.glaze.colour(a, 0), PS.glaze.colour(b, 0)) > 0.1);
  assert.ok(dist(PS.glaze.colour(a, 0, true), PS.glaze.colour(b, 0, true)) < 1e-6);
});

test('glazes: a single layer matches the spectral K-M reference', () => {
  const s = stack();
  PS.glaze.add(s, 0, B, 0.7, 1);
  const p = PS.spectralKm.LIST[B], paper = s.paperSpec.map((v) => v * 0.89);
  const want = PS.spectral.toLinearSrgb(PS.spectralKm.compositeOver(paper, p.K, p.S, 0.7 * PS.render.THICKNESS));
  assert.ok(dist(PS.glaze.colour(s, 0), want) < 1e-3);
});

test('glazes: one wash is one layer, a new wash starts another', () => {
  const s = stack();
  PS.glaze.add(s, 1, Y, 0.2, 1); PS.glaze.add(s, 1, Y, 0.3, 1); PS.glaze.add(s, 1, Y, 0.1, 2);
  assert.deepEqual(PS.glaze.layers(s, 1).map((l) => [l.wash, +l.mass.toFixed(3)]), [[1, 0.5], [2, 0.1]]);
  assert.equal(PS.glaze.layers(s, 0).length, 0);
});

test('glazes: lifting takes the top layer first and never more than there is', () => {
  const s = stack();
  PS.glaze.add(s, 0, Y, 0.5, 1); PS.glaze.add(s, 0, B, 0.3, 2);
  PS.glaze.lift(s, 0, 0.2);
  assert.deepEqual(PS.glaze.layers(s, 0).map((l) => +l.mass.toFixed(3)), [0.5, 0.1]);
  assert.ok(Math.abs(PS.glaze.lift(s, 0, 5) - 0.6) < 1e-6);
  assert.equal(PS.glaze.layers(s, 0).length, 0);
});

test('glazes: a full stack merges at the bottom and keeps the total', () => {
  const s = stack();
  for (let k = 0; k < 20; k++) PS.glaze.add(s, 0, k % 8, 0.1, k + 1);
  const l = PS.glaze.layers(s, 0);
  assert.equal(l.length, PS.glaze.MAX);
  assert.ok(Math.abs(l.reduce((a, b) => a + b.mass, 0) - 2) < 1e-5);
  assert.equal(l[l.length - 1].wash, 20);
});

// --- coffee ring ------------------------------------------------------------------
const CW = 90, CH = 90;
function dry(edge, marangoni, shape) {
  const d = PS.coffeeRing.create(CW, CH), mask = new Uint8Array(CW * CH);
  for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) mask[y * CW + x] = (shape || ((a, b) => Math.hypot(a - 45, b - 45) < 32))(x, y) ? 1 : 0;
  PS.coffeeRing.setShape(d, mask);
  PS.coffeeRing.fill(d, 1, 0.5);
  PS.coffeeRing.prepare(d, edge);
  const before = sum(d.pigment);
  let steps = 0;
  while (PS.coffeeRing.step(d, 1 / 60, { rate: 0.12, marangoni }) && steps++ < 5000);
  return { d, kept: sum(d.pigment) / before, dry: d.volume <= 0,
    ratio: ring(d.pigment, CW, CH, 45, 45, 29, 32) / ring(d.pigment, CW, CH, 45, 45, 0, 12) };
}

test('coffee ring: a pinned drop dries into a ring', () => {
  const r = dry(1, 0);
  assert.ok(r.dry);
  assert.ok(Math.abs(r.kept - 1) < 2e-3, `pigment kept ${r.kept}`);
  assert.ok(r.ratio > 3, `rim to centre ${r.ratio}`);
  assert.ok(r.d.pigment.every((v) => v >= 0));
});

test('coffee ring: even uniform evaporation makes one, a faster edge makes it stronger', () => {
  const even = dry(0, 0).ratio, fast = dry(1, 0).ratio;
  assert.ok(even > 1.2, `even ${even}`);
  assert.ok(fast > even, `${fast} vs ${even}`);
});

test('coffee ring: Marangoni flow weakens it, and at full strength nearly removes it', () => {
  const none = dry(1, 0).ratio, some = dry(1, 0.3).ratio, full = dry(1, 1).ratio;
  assert.ok(none > 2 * some && some > full, `${none} ${some} ${full}`);
  assert.ok(full < 3 && none > 10 * full, `rim to centre: ${none.toFixed(1)} without, ${full.toFixed(1)} with`);
});

test('coffee ring: separate puddles keep to themselves and dry without noise', () => {
  const left = (x, y) => Math.hypot(x - 24, y - 45) < 20, right = (x, y) => Math.hypot(x - 68, y - 45) < 14;
  const { d } = dry(1, 0, (x, y) => left(x, y) || right(x, y));
  const part = (test) => d.pigment.reduce((a, v, i) => a + (test(i % CW, Math.floor(i / CW)) ? v : 0), 0);
  // Fresh pigment is proportional to the film's shape, so compare with that.
  const shape = (test) => d.shape.reduce((a, v, i) => a + (test(i % CW, Math.floor(i / CW)) ? 0.5 * v : 0), 0);
  for (const t of [left, right]) assert.ok(Math.abs(part(t) / shape(t) - 1) < 2e-3);
  // Neighbouring cells in the middle must not alternate.
  for (const cx of [24, 68]) for (let x = cx - 4; x < cx + 4; x++) {
    const a = d.pigment[45 * CW + x], b = d.pigment[45 * CW + x + 1];
    assert.ok(Math.abs(a - b) < 0.1 * Math.max(a, b), `${a} next to ${b}`);
  }
});

test('coffee ring: any outline works, and nothing leaves it', () => {
  const inside = (x, y) => (x > 10 && x < 80 && y > 30 && y < 50) || Math.hypot(x - 25, y - 45) < 18;
  const r = dry(1, 0, inside);
  assert.ok(Math.abs(r.kept - 1) < 2e-3);
  r.d.pigment.forEach((v, i) => { if (!inside(i % CW, Math.floor(i / CW))) assert.equal(v, 0); });
});

// --- light ------------------------------------------------------------------------
test('light: the daylight formula reproduces the D65 table', () => {
  const d = PS.light.daylight(6504), k = PS.spectral.D65[16];     // both are 100 at 560 nm
  d.forEach((v, i) => assert.ok(Math.abs(v - 100 * PS.spectral.D65[i] / k) < 0.35, `${400 + 10 * i} nm: ${v}`));
});

test('light: known white points come out right', () => {
  for (const [spd, white] of [[PS.light.daylight(6504), 'D65'], [PS.light.daylight(5003), 'D50'], [PS.light.lamp(2856), 'A']]) {
    PS.light.white(spd).forEach((v, i) => assert.ok(Math.abs(v - PS.tonemap.WHITES[white][i]) < 0.02, `${white}: ${v}`));
  }
});

test('light: the adapted eye sees white paper as white, a camera does not', () => {
  const white = new Float32Array(31).fill(1), bulb = PS.light.lamp(2856);
  PS.light.see(white, bulb, true).forEach((v) => assert.ok(Math.abs(v - 1) < 0.02));
  const raw = PS.light.see(white, bulb, false);
  assert.ok(raw[0] > 1.5 && raw[2] < 0.4, `orange: ${raw}`);
});
