/* =============================================================================
 * lib/advanced/lbm.js — diffusion with the lattice-Boltzmann method (D2Q9).
 *
 * Instead of one number per cell ("how much ink"), keep nine: how much ink is
 * travelling in each of nine directions. Then repeat two steps:
 *
 *   collide  inside each cell, nudge the nine numbers toward their balance
 *   stream   everything moves one cell in its direction
 *
 * There is no Laplacian anywhere, yet the total ρ = Σ f_i obeys the diffusion
 * equation. How fast it spreads depends only on how strongly collisions forget
 * the direction of travel, given by the relaxation time τ:
 *
 *     D = (τ - 1/2) / 3        in cells² per step
 *
 * ANISOTROPY. The part of the nine numbers that matters is their net flow,
 * j = Σ e_i f_i. Forget the component along the fibre slowly and the component
 * across it quickly, and ink travels along fibres. So we collide with a 2 x 2
 * tensor instead of one τ:
 *
 *     f_i  <-  w_i (ρ + 3 e_i · A j),      A = I - T⁻¹
 *     T    =   τ_along · f fᵀ + τ_across · (I - f fᵀ)
 *
 * Rebuilding f from ρ and j alone ("regularised" LBM) also throws away the
 * higher-order noise that makes the plain scheme ring at small τ.
 *
 * WALLS. A number that would stream into a wall turns around and comes back.
 * This "bounce-back" is one line and conserves ink exactly.
 *
 * Public surface:
 *   PS.lbm.create(w, h)            -> { w, h, f, g, rho, wall }
 *   PS.lbm.add(state, i, amount)   -- put ink into cell i, at rest
 *   PS.lbm.step(state, { along, across, fibre, absorbency })
 *     along, across: diffusion rates in cells² per step
 *     fibre:         optional interleaved unit vectors
 *     absorbency:    optional field that scales both rates
 *   PS.lbm.DIRS, PS.lbm.WEIGHTS
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before advanced/lbm.js');

  const L = (PS.lbm = {});

  // Rest, four sides, four corners. OPPOSITE[i] points the other way.
  const EX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
  const EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
  const OPPOSITE = [0, 3, 4, 1, 2, 7, 8, 5, 6];
  const WEIGHT = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
  L.DIRS = EX.map(function (x, i) { return [x, EY[i]]; });
  L.WEIGHTS = WEIGHT;

  L.create = function (w, h) {
    const n = w * h;
    return {
      w: w, h: h,
      f: new Float32Array(n * 9),        // f[9 * cell + direction]
      g: new Float32Array(n * 9),        // the other half of the ping-pong
      rho: new Float32Array(n),
      wall: new Uint8Array(n)            // 1 = blocked
    };
  };

  L.add = function (s, i, amount) {
    for (let d = 0; d < 9; d++) s.f[9 * i + d] += WEIGHT[d] * amount;
    s.rho[i] += amount;
  };

  L.step = function (s, o) {
    const w = s.w, h = s.h, f = s.f, g = s.g;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (s.wall[i]) continue;
        const at = 9 * i;

        // What is here, and where is it heading?
        let rho = 0, jx = 0, jy = 0;
        for (let d = 0; d < 9; d++) {
          const v = f[at + d];
          rho += v; jx += EX[d] * v; jy += EY[d] * v;
        }

        // Collide: keep the share (1 - 1/τ) of the flow, per axis of the fibre.
        const soak = o.absorbency ? o.absorbency[i] : 1;
        const keepAlong = 1 - 1 / (0.5 + 3 * o.along * soak);
        const keepAcross = 1 - 1 / (0.5 + 3 * o.across * soak);
        const fx = o.fibre ? o.fibre[2 * i] : 1, fy = o.fibre ? o.fibre[2 * i + 1] : 0;
        const a = (jx * fx + jy * fy) * keepAlong;         // component along the fibre
        const c = (jy * fx - jx * fy) * keepAcross;        // and across it
        const qx = a * fx - c * fy, qy = a * fy + c * fx;

        // Stream: hand each share to the neighbour it is heading for.
        for (let d = 0; d < 9; d++) {
          const v = WEIGHT[d] * (rho + 3 * (EX[d] * qx + EY[d] * qy));
          const nx = x + EX[d], ny = y + EY[d];
          const j = ny * w + nx;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h || s.wall[j]) g[at + OPPOSITE[d]] = v;
          else g[9 * j + d] = v;
        }
      }
    }
    s.f = g;
    s.g = f;
    for (i = 0; i < s.rho.length; i++) {
      let r = 0;
      if (!s.wall[i]) for (let d = 0; d < 9; d++) r += g[9 * i + d];
      s.rho[i] = r;
    }
  };

})();
