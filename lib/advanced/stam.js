/* =============================================================================
 * lib/advanced/stam.js — Stam Stable Fluids reference (CPU).
 *
 * Implements the four-step incompressible-fluid update from Jos Stam's
 * 1999 paper:
 *
 *   1. Add forces      -- velocity += external accelerations * dt
 *   2. Advect velocity -- semi-Lagrangian back-trace, unconditionally stable
 *   3. Diffuse         -- (skipped at viscosity=0; we instead just damp velocity)
 *   4. Project         -- subtract pressure gradient so velocity is divergence-free
 *
 * Step 4 is the key thing missing from lib/fluid.js. Without projection
 * the explicit Curtis solver allows compressible artifacts (water can
 * vanish or pile up unphysically). With projection, mass is conserved
 * exactly (within Jacobi tolerance).
 *
 * This module is the CPU oracle for the GPU implementation in chapter
 * advanced/04. It's slow but readable and gives the same qualitative
 * results.
 *
 * Public surface:
 *   PS.stam.create(w, h)         -> { u, v, uTmp, vTmp, p, div, pTmp, w, h }
 *   PS.stam.step(state, opts)    opts: { dt, iters, viscosity, addForces? }
 *   PS.stam.maxDivergence(state) -- diagnostic for chapter 04's "before / after" panel
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.grid, 'core.js + grid.js must load before stam.js');

  const ST = (PS.stam = {});

  ST.create = function (w, h) {
    return {
      w: w, h: h,
      u: PS.grid.create(w, h),
      v: PS.grid.create(w, h),
      uTmp: PS.grid.create(w, h),
      vTmp: PS.grid.create(w, h),
      p: PS.grid.create(w, h),
      pTmp: PS.grid.create(w, h),
      div: PS.grid.create(w, h)
    };
  };

  // -- semi-Lagrangian advection -------------------------------------------
  function advect(field, out, u, v, dt, w, h) {
    const sample = PS.grid.sampleBilinear;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const px = x - u[i] * dt;
        const py = y - v[i] * dt;
        out[i] = sample(field, w, h, px, py);
      }
    }
  }

  // -- pressure projection: solve ∇²p = ∇·u, then u -= ∇p ---------------------
  // We use Jacobi iteration: at each step, p[i,j] is replaced by the
  // average of its neighbours minus the local divergence. After ~30 iters
  // Jacobi converges enough for visual purposes; rigorous solvers use
  // multigrid or conjugate-gradient.

  function computeDivergence(state) {
    const w = state.w, h = state.h;
    const u = state.u, v = state.v, div = state.div;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const uL = x > 0     ? u[i - 1] : u[i];
        const uR = x < w - 1 ? u[i + 1] : u[i];
        const vU = y > 0     ? v[i - w] : v[i];
        const vD = y < h - 1 ? v[i + w] : v[i];
        div[i] = -0.5 * ((uR - uL) + (vD - vU));
      }
    }
  }

  function jacobiPressure(state, iters) {
    const w = state.w, h = state.h;
    const div = state.div;
    let p = state.p, pTmp = state.pTmp;
    p.fill(0);
    pTmp.fill(0);
    for (let k = 0; k < iters; k++) {
      let i = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i++) {
          const pL = x > 0     ? p[i - 1] : p[i];
          const pR = x < w - 1 ? p[i + 1] : p[i];
          const pU = y > 0     ? p[i - w] : p[i];
          const pD = y < h - 1 ? p[i + w] : p[i];
          pTmp[i] = (pL + pR + pU + pD + div[i]) * 0.25;
        }
      }
      const t = p; p = pTmp; pTmp = t;
    }
    state.p = p;
    state.pTmp = pTmp;
  }

  function subtractPressureGradient(state) {
    const w = state.w, h = state.h;
    const u = state.u, v = state.v, p = state.p;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const pL = x > 0     ? p[i - 1] : p[i];
        const pR = x < w - 1 ? p[i + 1] : p[i];
        const pU = y > 0     ? p[i - w] : p[i];
        const pD = y < h - 1 ? p[i + w] : p[i];
        u[i] -= 0.5 * (pR - pL);
        v[i] -= 0.5 * (pD - pU);
      }
    }
  }

  // -- one full step --------------------------------------------------------

  ST.step = function (state, opts) {
    const dt = opts.dt;
    const iters = Math.max(1, opts.iters || 30);
    const visc = opts.viscosity != null ? opts.viscosity : 0.05;
    const w = state.w, h = state.h;

    // Optional forces hook -- caller can mutate state.u/state.v before step.
    if (opts.addForces) opts.addForces(state, dt);

    // Velocity self-advect.
    advect(state.u, state.uTmp, state.u, state.v, dt, w, h);
    advect(state.v, state.vTmp, state.u, state.v, dt, w, h);
    state.u.set(state.uTmp);
    state.v.set(state.vTmp);

    // Cheap viscosity: exponential damp (skip true diffusion for clarity).
    const k = Math.max(0, 1 - visc * dt);
    for (let i = 0; i < state.u.length; i++) {
      state.u[i] *= k;
      state.v[i] *= k;
    }

    // Project: enforce ∇·u = 0.
    computeDivergence(state);
    jacobiPressure(state, iters);
    subtractPressureGradient(state);

    // Boundary conditions: no flow across edges.
    for (let x = 0; x < w; x++) {
      state.v[x] = 0;
      state.v[(h - 1) * w + x] = 0;
    }
    for (let y = 0; y < h; y++) {
      state.u[y * w] = 0;
      state.u[y * w + (w - 1)] = 0;
    }
  };

  // Diagnostic: after step(), max divergence should be near zero.
  ST.maxDivergence = function (state) {
    computeDivergence(state);
    let m = 0;
    for (let i = 0; i < state.div.length; i++) {
      const a = Math.abs(state.div[i]);
      if (a > m) m = a;
    }
    return m;
  };

})();
