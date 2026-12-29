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
 * Step 4 is the key thing missing from lib/fluid.js: it makes the flow
 * incompressible, so fluid pushed in one place has to move somewhere else.
 * The projection is approximate. How much divergence is left depends on the
 * iteration count and on the method (see solvePressure below).
 *
 * Public surface:
 *   PS.stam.create(w, h)         -> { u, v, uTmp, vTmp, p, div, pTmp, w, h }
 *   PS.stam.step(state, opts)
 *     opts: { dt, viscosity, addForces?,
 *             iters   pressure sweeps, default 30; 0 skips the projection
 *             method  'sor' (default) or 'jacobi'
 *             wet     optional water field; dry cells count as open air }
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
  //
  // `wet` is optional. Without it the whole grid is fluid. With it, dry cells
  // are open air: their pressure is zero, and they do not count toward the
  // divergence. That lets a puddle slide downhill as one body instead of
  // having to push a page full of invisible fluid out of its way.

  const DRY = 1e-4;

  function computeDivergence(state, wet) {
    const w = state.w, h = state.h;
    const u = state.u, v = state.v, div = state.div;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (wet && wet[i] <= DRY) { div[i] = 0; continue; }
        const uL = x > 0     && (!wet || wet[i - 1] > DRY) ? u[i - 1] : u[i];
        const uR = x < w - 1 && (!wet || wet[i + 1] > DRY) ? u[i + 1] : u[i];
        const vU = y > 0     && (!wet || wet[i - w] > DRY) ? v[i - w] : v[i];
        const vD = y < h - 1 && (!wet || wet[i + w] > DRY) ? v[i + w] : v[i];
        div[i] = -0.5 * ((uR - uL) + (vD - vU));
      }
    }
  }

  // Both solvers repeat one local rule: "set my pressure to the average of my
  // neighbours, corrected by my divergence".
  //
  // Jacobi computes every cell from the previous sweep. News travels one cell
  // per sweep, so on a 100-cell grid 30 sweeps barely make a dent.
  //
  // SOR ("successive over-relaxation") colours the grid like a chessboard and
  // updates black, then white, so the second half already sees the new values.
  // It also overshoots on purpose by the factor OMEGA. Same work per sweep,
  // several times less divergence left. Red-black ordering has no dependency
  // within a colour, so it still maps to the GPU.
  const OMEGA = 1.9;

  function solvePressure(state, iters, method, wet) {
    if (method === 'jacobi') jacobi(state, iters, wet);
    else sor(state, iters, wet);
  }

  function jacobi(state, iters, wet) {
    const w = state.w, h = state.h;
    const div = state.div;
    let p = state.p, pTmp = state.pTmp;
    p.fill(0);
    pTmp.fill(0);
    for (let k = 0; k < iters; k++) {
      let i = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i++) {
          if (wet && wet[i] <= DRY) continue;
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

  function sor(state, iters, wet) {
    const w = state.w, h = state.h;
    const div = state.div, p = state.p;
    p.fill(0);
    for (let k = 0; k < iters; k++) {
      for (let colour = 0; colour < 2; colour++) {
        for (let y = 0; y < h; y++) {
          for (let x = (y + colour) & 1; x < w; x += 2) {
            const i = y * w + x;
            if (wet && wet[i] <= DRY) continue;
            const c = p[i];
            const pL = x > 0     ? p[i - 1] : c;
            const pR = x < w - 1 ? p[i + 1] : c;
            const pU = y > 0     ? p[i - w] : c;
            const pD = y < h - 1 ? p[i + w] : c;
            p[i] = c + OMEGA * ((pL + pR + pU + pD + div[i]) * 0.25 - c);
          }
        }
      }
    }
  }

  function subtractPressureGradient(state, wet) {
    const w = state.w, h = state.h;
    const u = state.u, v = state.v, p = state.p;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (wet && wet[i] <= DRY) {
          // Nothing flows in open air. Fade rather than cut, so a front that
          // is just arriving is not stopped dead.
          u[i] *= 0.5; v[i] *= 0.5;
          continue;
        }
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
    // `opts.iters || 30` would turn an explicit 0 into 30.
    const iters = opts.iters != null ? Math.max(0, opts.iters) : 30;
    const wet = opts.wet || null;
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
    if (iters > 0) {
      computeDivergence(state, wet);
      solvePressure(state, iters, opts.method, wet);
      subtractPressureGradient(state, wet);
    }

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

  // Diagnostic: the largest divergence left anywhere on the grid.
  ST.maxDivergence = function (state) {
    computeDivergence(state, null);
    let m = 0;
    for (let i = 0; i < state.div.length; i++) {
      const a = Math.abs(state.div[i]);
      if (a > m) m = a;
    }
    return m;
  };

})();
