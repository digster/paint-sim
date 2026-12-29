'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, sum } = require('./helpers/load');
const PS = load(['lib/core.js', 'lib/advanced/sph.js', 'lib/advanced/lbm.js', 'lib/advanced/aniso.js']);

const energy = (s) => { let e = 0; for (let i = 0; i < s.n; i++) e += s.vx[i] ** 2 + s.vy[i] ** 2; return e / s.n; };
function bounds(s) {
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < s.n; i++) { x0 = Math.min(x0, s.x[i]); x1 = Math.max(x1, s.x[i]); y0 = Math.min(y0, s.y[i]); y1 = Math.max(y1, s.y[i]); }
  return { w: x1 - x0, h: y1 - y0, x0, x1, y0, y1 };
}

test('SPH: a drop falls, spreads on the paper and comes to rest', () => {
  const s = PS.sph.create({ w: 400, h: 200, radius: 12, max: 800 });
  const n = PS.sph.addDrop(s, 200, 60, 30, 0, 0);
  assert.ok(n > 60);
  for (let f = 0; f < 60; f++) PS.sph.step(s, { dt: 1 / 60 });
  for (let f = 0; f < 600; f++) PS.sph.step(s, { dt: 1 / 60 });
  assert.equal(s.n, n);
  const b = bounds(s);
  assert.ok(b.x0 >= 0 && b.x1 <= 400 && b.y0 >= 0 && b.y1 <= 200, 'stays inside the box');
  assert.ok(b.y1 > 190, 'rests on the paper');
  assert.ok(b.w > 60 && b.h < 45, `spread to ${b.w.toFixed(0)} x ${b.h.toFixed(0)}`);
  assert.ok(energy(s) < 200, `still moving: ${energy(s)}`);
});

test('SPH: without gravity a square blob pulls itself round', () => {
  const s = PS.sph.create({ w: 300, h: 300, radius: 12, max: 800 });
  for (let y = 0; y < 8; y++) for (let x = 0; x < 20; x++) { const i = s.n++; s.x[i] = 90 + x * 6; s.y[i] = 126 + y * 6; }
  const before = bounds(s);
  for (let f = 0; f < 900; f++) PS.sph.step(s, { dt: 1 / 60, gravity: 0 });
  const after = bounds(s);
  assert.ok(after.w / after.h < 0.75 * (before.w / before.h), `${before.w / before.h} -> ${after.w / after.h}`);
});

test('SPH: extreme settings and big time steps stay finite', () => {
  const s = PS.sph.create({ w: 200, h: 150, radius: 12, max: 600 });
  for (let k = 0; k < 6; k++) PS.sph.addDrop(s, 100, 70, 40, 900, -900);
  assert.equal(s.n, 600);
  for (let f = 0; f < 200; f++) PS.sph.step(s, { dt: 1 / 30, stiffness: 2000, gravity: 3000, viscosity: 1 });
  for (let i = 0; i < s.n; i++) assert.ok(Number.isFinite(s.x[i]) && Number.isFinite(s.vy[i]));
});

/** Second moments of an ink blob around its start. */
function moments(field, w, cx, cy) {
  let m = 0, xx = 0, yy = 0, xy = 0;
  field.forEach((v, i) => { const x = i % w - cx, y = Math.floor(i / w) - cy; m += v; xx += v * x * x; yy += v * y * y; xy += v * x * y; });
  return { m, xx: xx / m, yy: yy / m, xy: xy / m };
}

test('LBM: diffuses at exactly the requested rate', () => {
  for (const D of [0.05, 0.17, 0.4]) {
    const n = 101, s = PS.lbm.create(n, n);
    PS.lbm.add(s, 50 * n + 50, 1);
    for (let k = 0; k < 150; k++) PS.lbm.step(s, { along: D, across: D });
    const m = moments(s.rho, n, 50, 50);
    assert.ok(Math.abs(m.m - 1) < 1e-4, `ink kept: ${m.m}`);
    assert.ok(Math.abs(m.xx / (2 * D * 150) - 1) < 0.03, `D ${D}: variance ${m.xx}, theory ${2 * D * 150}`);
    assert.ok(Math.abs(m.xx - m.yy) < 0.02 * m.xx);
  }
});

test('LBM: follows the fibres, like the finite-difference version', () => {
  const n = 101, s = PS.lbm.create(n, n), a = 35 * Math.PI / 180, T = 120;
  const fibre = new Float32Array(n * n * 2);
  for (let i = 0; i < n * n; i++) { fibre[2 * i] = Math.cos(a); fibre[2 * i + 1] = Math.sin(a); }
  PS.lbm.add(s, 50 * n + 50, 1);
  let A = new Float32Array(n * n), B = new Float32Array(n * n);
  A[50 * n + 50] = 1;
  for (let k = 0; k < T; k++) { PS.lbm.step(s, { along: 0.3, across: 0.03, fibre }); PS.aniso.step(A, B, fibre, n, n, 0.3, 0.03, 1); [A, B] = [B, A]; }
  const p = moments(s.rho, n, 50, 50), q = moments(A, n, 50, 50);
  assert.ok(Math.abs(0.5 * Math.atan2(2 * p.xy, p.xx - p.yy) * 180 / Math.PI - 35) < 1.5);
  for (const k of ['xx', 'yy', 'xy']) assert.ok(Math.abs(p[k] / q[k] - 1) < 0.05, `${k}: ${p[k]} vs ${q[k]}`);
});

test('LBM: walls hold ink back and lose none', () => {
  const n = 40, s = PS.lbm.create(n, n);
  for (let y = 0; y < n; y++) s.wall[y * n + 20] = 1;
  PS.lbm.add(s, 20 * n + 10, 5);
  for (let k = 0; k < 2000; k++) PS.lbm.step(s, { along: 0.3, across: 0.3 });
  let right = 0;
  s.rho.forEach((v, i) => { if (i % n >= 20) right += v; });
  assert.equal(right, 0);
  assert.ok(Math.abs(sum(s.rho) - 5) < 5e-3);
  assert.ok(Math.abs(s.rho[0] / (5 / (20 * n)) - 1) < 0.05, 'evens out on its own side');
});
