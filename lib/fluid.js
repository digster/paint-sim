/* =============================================================================
 * lib/fluid.js — Curtis-style shallow-water solver.
 *
 * Models the surface water layer with a height field `H` and a 2D velocity
 * field `(u, v)`. Each step:
 *
 *   1. update velocity from external forces (paper-tilt gravity) and from
 *      the gradient of water height (high water flows toward low water).
 *   2. apply viscous damping (water doesn't accelerate forever).
 *   3. advect the water height with the velocity field (semi-Lagrangian).
 *   4. advect the velocity field by itself (semi-Lagrangian self-advection).
 *   5. apply boundary conditions (clamp to grid).
 *
 * This is the explicit-Eulerian version of the Curtis 1997 model. It is
 * NOT incompressible (no pressure projection) — that's the advanced track's
 * Stable Fluids chapter. For watercolour the explicit version looks fine
 * because the dominant motion is gravity-driven on a slightly tilted page;
 * incompressibility errors aren't visually perceptible.
 *
 * Stability: we enforce a CFL clamp inside step(). If the user slides
 * viscosity down to 0 and tilt to max, we substep. Without this clamp the
 * sim NaNs out within a few frames at extreme settings.
 *
 * Public surface:
 *   PS.fluid.create(w, h)       -> { u, v, w, h }   (Float32Array fields)
 *   PS.fluid.step(state, opts)
 *     state.u, state.v, state.water  -- the live fields
 *     opts: { dt, viscosity, tiltX, tiltY, gravity, evapRate, scratch }
 *     scratch: { uTmp, vTmp, wTmp }  -- pre-allocated swap buffers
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
    const subSteps = Math.max(1, Math.ceil(dtTotal / cflDt));
    const dt = dtTotal / subSteps;

    for (let s = 0; s < subSteps; s++) {
      addForcesAndPressure(u, v, water, w, h, dt, tiltX, tiltY, grav);
      damp(u, v, dt, visc);
      // Advect water with the current velocity field.
      advectField(water, sc.wTmp, u, v, dt, w, h);
      // The advected water becomes the new water field.
      water.set(sc.wTmp);
      // Self-advect velocities.
      advectField(u, sc.uTmp, u, v, dt, w, h);
      advectField(v, sc.vTmp, u, v, dt, w, h);
      u.set(sc.uTmp);
      v.set(sc.vTmp);
      enforceBoundary(u, v, water, w, h);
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
  // advectField — generic semi-Lagrangian advection. Used for the water
  // height and the velocity components themselves.
  // ---------------------------------------------------------------------------

  function advectField(field, out, u, v, dt, w, h) {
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

  // ---------------------------------------------------------------------------
  // enforceBoundary — no flow across the edges of the page. We zero out the
  // normal component of velocity at the boundary, and clamp water height to
  // be non-negative everywhere.
  // ---------------------------------------------------------------------------

  function enforceBoundary(u, v, water, w, h) {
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
    // Water non-negative.
    for (let i = 0; i < water.length; i++) {
      if (water[i] < 0) water[i] = 0;
    }
  }

})();
