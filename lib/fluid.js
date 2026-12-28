/* =============================================================================
 * lib/fluid.js — Curtis-style shallow-water solver.
 *
 * Models the surface water layer with a height field `H` and a 2D velocity
 * field `(u, v)`. Each step:
 *
 *   1. update velocity from external forces (paper-tilt gravity) and from
 *      the gradient of water height (high water flows toward low water).
 *   2. apply viscous damping (water doesn't accelerate forever).
 *   3. transport the water height with the velocity field. This uses the
 *      conservative flux form (PS.grid.transport), so no water appears or
 *      vanishes while it flows; only evaporation removes any.
 *   4. advect the velocity field by itself (semi-Lagrangian self-advection).
 *   5. apply boundary conditions (clamp to grid).
 *
 * This is the explicit-Eulerian version of the Curtis 1997 model. It is
 * NOT incompressible (no pressure projection) — that's the advanced track's
 * Stable Fluids chapter. For a thin film that is fine: where the flow
 * converges the film simply gets deeper, and the height gradient pushes back.
 *
 * Stability: we enforce a CFL clamp inside step(). If the user slides
 * viscosity down to 0 and tilt to max, we substep. Without this clamp the
 * sim NaNs out within a few frames at extreme settings.
 *
 * Public surface:
 *   PS.fluid.create(w, h)       -> { u, v, uTmp, vTmp, wTmp }  (Float32Array fields)
 *   PS.fluid.step(state, opts)
 *     state.u, state.v, state.water  -- the live fields
 *     state.w, state.h               -- grid size
 *     state.scratch: { uTmp, vTmp, wTmp }  -- pre-allocated swap buffers
 *     opts: { dt, viscosity, tiltX, tiltY, gravity }
 *
 * The caller owns all fields and supplies scratch buffers; nothing here
 * allocates inside step().
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.grid, 'core.js + grid.js must load before fluid.js');

  const F = (PS.fluid = {});

  // ---------------------------------------------------------------------------
  // create() — allocate scratch fields. Returns u, v zero-initialised. The
  // caller passes their own water field separately (because in the full sim
  // it's shared with capillary.js).
  // ---------------------------------------------------------------------------

  F.create = function (w, h) {
    return {
      u: PS.grid.create(w, h),
      v: PS.grid.create(w, h),
      uTmp: PS.grid.create(w, h),
      vTmp: PS.grid.create(w, h),
      wTmp: PS.grid.create(w, h)
    };
  };

  // ---------------------------------------------------------------------------
  // step() — one fluid update.
  //
  // We use a *fixed* simulation timestep regardless of frame rate. The
  // chapter passes us a real dt, but we substep internally so that the
  // effective dt is small enough to be stable. CFL bound: max(|u|)*dt < 1
  // (one cell per step). We compute max|u| once at the top of the step.
  // ---------------------------------------------------------------------------

  F.step = function (state, opts) {
    const w = state.w;
    const h = state.h;
    const u = state.u;
    const v = state.v;
    const water = state.water;
    const sc = state.scratch;
    const dtTotal = opts.dt;
    const visc = PS.clamp(opts.viscosity != null ? opts.viscosity : 0.1, 0, 1);
    const tiltX = opts.tiltX || 0;       // radians, positive = page tipped right
    const tiltY = opts.tiltY || 0;       // radians, positive = page tipped down
    const grav = opts.gravity != null ? opts.gravity : 9.8;

    // CFL substep count.
    let umax = 0;
    for (let i = 0; i < u.length; i++) {
      const a = Math.abs(u[i]);
      const b = Math.abs(v[i]);
      if (a > umax) umax = a;
      if (b > umax) umax = b;
    }
    // Even with low velocity we still substep at least once.
    const cflDt = umax > 1e-4 ? 0.6 / umax : dtTotal;
    // Capped so that one slow frame cannot snowball into ever more work. The
    // transport step stays stable past the cap, it just lags a little.
    const subSteps = Math.min(12, Math.max(1, Math.ceil(dtTotal / cflDt)));
    const dt = dtTotal / subSteps;

    for (let s = 0; s < subSteps; s++) {
      addForcesAndPressure(u, v, water, w, h, dt, tiltX, tiltY, grav);
      damp(u, v, dt, visc);
      // Water is a mass: move it with the conservative transport step.
      PS.grid.transport(water, sc.wTmp, u, v, dt, w, h);
      water.set(sc.wTmp);
      // Velocity is not a mass: semi-Lagrangian self-advection is fine.
      advectVelocity(u, v, sc.uTmp, sc.vTmp, dt, w, h);
      u.set(sc.uTmp);
      v.set(sc.vTmp);
      enforceBoundary(u, v, w, h);
    }
  };

  // ---------------------------------------------------------------------------
  // addForcesAndPressure — gravity from page tilt, plus a "pressure" force
  // proportional to the gradient of the water column height. The latter is
  // what makes water flow downhill on the height field even when the page is
  // flat (the surface tries to level itself out).
  //
  // We use a simple central-difference gradient and a small pressure
  // coefficient. For a real shallow-water solver this would couple to the
  // momentum equation more carefully; for this lib it's expressive enough.
  // ---------------------------------------------------------------------------

  function addForcesAndPressure(u, v, water, w, h, dt, tiltX, tiltY, grav) {
    // Gravity components from tilt. Small-angle approximation: a page tilted
    // by angle θ has horizontal acceleration ~ g*sin(θ). For watercolour the
    // tilts are small, so sin(θ)≈θ.
    const ax = grav * tiltX;
    const ay = grav * tiltY;

    // Pressure coefficient. Tuned so that a 1-unit water height difference
    // accelerates ~5 cells/s². Keeps the solver well-behaved.
    const kp = 5.0;

    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const left  = x > 0     ? water[i - 1] : water[i];
        const right = x < w - 1 ? water[i + 1] : water[i];
        const up    = y > 0     ? water[i - w] : water[i];
        const down  = y < h - 1 ? water[i + w] : water[i];
        const dHx = (right - left) * 0.5;
        const dHy = (down - up) * 0.5;

        // Only apply forces where there's water; otherwise we accelerate
        // empty cells.
        if (water[i] > 1e-4) {
          u[i] += (ax - kp * dHx) * dt;
          v[i] += (ay - kp * dHy) * dt;
        } else {
          // Damp residual velocity in dry cells aggressively (avoids ghost
          // motion lingering after a stroke dries).
          u[i] *= 0.5;
          v[i] *= 0.5;
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // damp — exponential viscosity decay. Pure multiplicative shrink each step.
  // ---------------------------------------------------------------------------

  function damp(u, v, dt, visc) {
    // Equivalent to du/dt = -visc * u  =>  u *= exp(-visc * dt). We use the
    // first-order approximation since visc*dt is small in practice.
    const k = Math.max(0, 1 - visc * dt);
    for (let i = 0; i < u.length; i++) {
      u[i] *= k;
      v[i] *= k;
    }
  }

  // ---------------------------------------------------------------------------
  // advectVelocity — semi-Lagrangian: each cell traces back along the flow and
  // samples the velocity it finds there. Same bilinear lookup as
  // PS.grid.sampleBilinear, written out so that u and v share one trace.
  // ---------------------------------------------------------------------------

  function advectVelocity(u, v, uOut, vOut, dt, w, h) {
    const xMax = w - 1, yMax = h - 1;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        // Still water stays still; skip the lookup.
        if (u[i] === 0 && v[i] === 0) { uOut[i] = 0; vOut[i] = 0; continue; }
        let px = x - u[i] * dt, py = y - v[i] * dt;
        px = px < 0 ? 0 : px > xMax ? xMax : px;
        py = py < 0 ? 0 : py > yMax ? yMax : py;
        const x0 = px | 0, y0 = py | 0;
        const fx = px - x0, fy = py - y0;
        const a = y0 * w + x0;
        const b = x0 < xMax ? a + 1 : a;
        const c = y0 < yMax ? a + w : a;
        const d = c + (b - a);
        const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
        uOut[i] = u[a] * wa + u[b] * wb + u[c] * wc + u[d] * wd;
        vOut[i] = v[a] * wa + v[b] * wb + v[c] * wc + v[d] * wd;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // enforceBoundary — no flow across the edges of the page: the velocity
  // component pointing at each edge is zeroed.
  // ---------------------------------------------------------------------------

  function enforceBoundary(u, v, w, h) {
    // Top and bottom rows.
    for (let x = 0; x < w; x++) {
      v[x] = 0;
      v[(h - 1) * w + x] = 0;
    }
    // Left and right columns.
    for (let y = 0; y < h; y++) {
      u[y * w] = 0;
      u[y * w + (w - 1)] = 0;
    }
  }

})();
