'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FOUNDATION, load, sum } = require('./helpers/load');

const PS = load(FOUNDATION.concat(['lib/advanced/stam.js', 'lib/advanced/aniso.js']));
const N = 96;

/** A radial burst: the most divergent smooth field there is. */
function burst() {
  const s = PS.stam.create(N, N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = x - 48, dy = y - 48, k = Math.exp(-(dx * dx + dy * dy) / 200);
    s.u[y * N + x] = dx * k; s.v[y * N + x] = dy * k;
  }
  return s;
}
function residual(opts) {
  const s = burst(), before = PS.stam.maxDivergence(s);
  PS.stam.step(s, Object.assign({ dt: 1e-6, viscosity: 0 }, opts));
  return PS.stam.maxDivergence(s) / before;
}

test('zero iterations really means no projection', () => {
  assert.ok(Math.abs(residual({ iters: 0 }) - 1) < 0.01);
});

test('SOR removes most divergence in 30 sweeps, and beats Jacobi', () => {
  const sor = residual({ iters: 30 }), jacobi = residual({ iters: 30, method: 'jacobi' });
  assert.ok(sor < 0.1, `sor ${sor}`);
  assert.ok(sor < jacobi / 5, `jacobi ${jacobi}`);
});

test('a wet patch falls as one body: open air exerts no pressure', () => {
  const s = PS.stam.create(N, N), wet = PS.grid.create(N, N);
  for (let y = 20; y < 50; y++) for (let x = 30; x < 60; x++) wet[y * N + x] = 1;
  for (let f = 0; f < 30; f++) {
    PS.stam.step(s, { dt: 1 / 60, iters: 24, viscosity: 0, wet,
      addForces(st, dt) { for (let i = 0; i < wet.length; i++) if (wet[i]) st.v[i] += dt; } });
  }
  const middle = s.v[35 * N + 45];
  assert.ok(middle > 0.35 && middle < 0.6, `v = ${middle}, free fall is 0.5`);
});

/** Long-axis angle (degrees) of a point of ink after diffusing in a uniform fibre field. */
function spreadAngle(deg) {
  const n = 97, a = deg * Math.PI / 180, fibre = new Float32Array(n * n * 2);
  for (let i = 0; i < n * n; i++) { fibre[2 * i] = Math.cos(a); fibre[2 * i + 1] = Math.sin(a); }
  let src = new Float32Array(n * n), dst = new Float32Array(n * n);
  src[48 * n + 48] = 1;
  for (let k = 0; k < 80; k++) { PS.aniso.step(src, dst, fibre, n, n, 0.85, 0.04, 0.45); [src, dst] = [dst, src]; }
  let xx = 0, yy = 0, xy = 0;
  src.forEach((v, i) => { const x = i % n - 48, y = Math.floor(i / n) - 48; xx += v * x * x; yy += v * y * y; xy += v * x * y; });
  return 0.5 * Math.atan2(2 * xy, xx - yy) * 180 / Math.PI;
}

test('ink spreads along the fibre, not along its mirror image', () => {
  for (const deg of [20, 45, 70, -30]) {
    assert.ok(Math.abs(spreadAngle(deg) - deg) < 2, `fibre ${deg}, ink ${spreadAngle(deg)}`);
  }
});

test('anisotropic diffusion stays bounded at every slider setting', () => {
  const n = 48, fibre = new Float32Array(n * n * 2);
  for (let i = 0; i < n * n; i++) { fibre[2 * i] = Math.cos(i * 0.01); fibre[2 * i + 1] = Math.sin(i * 0.01); }
  for (const [dPar, dPer, dt] of [[0.85, 0.85, 0.45], [1.5, 0.04, 0.45], [1.5, 1.5, 0.6], [0, 0, 0.6]]) {
    let src = new Float32Array(n * n), dst = new Float32Array(n * n);
    src[24 * n + 24] = 1;
    const safe = PS.aniso.stableDt(dPar, dPer, dt);
    assert.ok(safe <= dt);
    for (let k = 0; k < 300; k++) { PS.aniso.step(src, dst, fibre, n, n, dPar, dPer, safe); [src, dst] = [dst, src]; }
    assert.ok(src.every((v) => Math.abs(v) <= 1), `${dPar}/${dPer}/${dt}`);
    if (dPar === dPer) assert.ok(Math.abs(sum(src) - 1) < 1e-3);
  }
});

test('ink is conserved where the fibres curve', () => {
  const n = 64, fibre = new Float32Array(n * n * 2);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const a = Math.sin(x * 0.11) * 1.2 + Math.cos(y * 0.1) * 1.3;
    fibre[2 * (y * n + x)] = Math.cos(a); fibre[2 * (y * n + x) + 1] = Math.sin(a);
  }
  let src = new Float32Array(n * n), dst = new Float32Array(n * n);
  for (let y = 25; y < 35; y++) for (let x = 20; x < 30; x++) src[y * n + x] = 1;
  for (let k = 0; k < 400; k++) { PS.aniso.step(src, dst, fibre, n, n, 0.85, 0.04, 0.45); [src, dst] = [dst, src]; }
  assert.ok(Math.abs(sum(src) / 100 - 1) < 1e-3, `ink left: ${sum(src)}%`);
});
