'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FOUNDATION, load, sum } = require('./helpers/load');

const PS = load(FOUNDATION);
const W = 256, H = 192;
const buffers = () => ({ w: W, h: H, water: PS.grid.create(W, H), deposit: PS.grid.create(W, H) });
const PARAMS = { radius: 10, hardness: 0.3, water: 0.4, pigment: 0.3 };

/** Total pigment laid by a 120 px horizontal drag delivered in `step`-px events. */
function drag(step) {
  const b = buffers();
  const stroke = PS.brush.createStroke(b);
  stroke.begin({ x: 60, y: 90 }, PARAMS);
  for (let x = 60 + step; x < 180; x += step) stroke.extend({ x, y: 90 }, PARAMS);
  stroke.extend({ x: 180, y: 90 }, PARAMS);
  stroke.end();
  return sum(b.deposit);
}

test('a click (zero-length path) deposits exactly one stamp', () => {
  const one = buffers(), two = buffers(), live = buffers();
  PS.brush.stroke(one, [{ x: 100, y: 100 }], PARAMS);
  PS.brush.stroke(two, [{ x: 100, y: 100 }, { x: 100, y: 100 }], PARAMS);
  PS.brush.createStroke(live).begin({ x: 100, y: 100 }, PARAMS);
  assert.ok(sum(one.deposit) > 0);
  assert.equal(sum(two.deposit), sum(one.deposit));
  assert.equal(sum(live.deposit), sum(one.deposit));
});

test('pigment laid does not depend on how fast the pointer events arrive', () => {
  const reference = drag(120);
  for (const step of [0.5, 1, 2, 3.4, 3.6, 7, 25]) {
    const ratio = drag(step) / reference;
    assert.ok(Math.abs(ratio - 1) < 0.04, `step ${step}: ratio ${ratio}`);
  }
});

test('extend() before begin() starts a stroke instead of throwing', () => {
  const b = buffers();
  PS.brush.createStroke(b).extend({ x: 50, y: 50 }, PARAMS);
  assert.ok(sum(b.deposit) > 0);
});

test('pressure scales the load, and off-grid stamps are clipped safely', () => {
  const full = buffers(), half = buffers(), off = buffers();
  PS.brush.stroke(full, [{ x: 100, y: 100, pressure: 1 }], PARAMS);
  PS.brush.stroke(half, [{ x: 100, y: 100, pressure: 0.5 }], PARAMS);
  assert.ok(Math.abs(sum(half.deposit) / sum(full.deposit) - 0.5) < 1e-6);
  PS.brush.stroke(off, [{ x: -500, y: -500 }], PARAMS);
  assert.equal(sum(off.deposit), 0);
});
