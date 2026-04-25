/* =============================================================================
 * lib/pigment_layer.js — pigment fields: deposit, advect, settle, edge-migrate.
 *
 * The simulation tracks per-pigment concentration in two places:
 *
 *   suspended  -- pigment dissolved in the water layer. Moves with the flow.
 *   deposited  -- pigment that has settled onto the paper. Stays put.
 *
 * Both are 2D scalar fields (Float32Array of length w*h). For multi-pigment
 * scenes we keep one pair of fields per pigment and process them
 * independently (KM mixing happens at render time).
 *
 * Operations:
 *
 *   deposit(suspended, water, depositMask, ...)
 *      Apply the brush deposit mask. Adds water, adds suspended pigment.
 *
 *   advect(suspended_in, suspended_out, u, v, dt, w, h)
 *      Move suspended pigment with the velocity field via semi-Lagrangian
 *      back-trace.
 *
 *   settle(suspended, deposited, water, settling, density)
 *      Convert a fraction of suspended pigment into deposited pigment based
 *      on local water depth and pigment density. Higher density pigments
 *      settle faster.
 *
 *   lift(suspended, deposited, water, liftRate)
 *      The reverse of settle: re-suspend deposited pigment when fresh water
 *      lands on it. This is what enables "lifting" (mopping up paint).
 *
 *   edgeMigrate(suspended, water, evapMap, strength)
 *      Drive suspended pigment toward cells that are evaporating fastest --
 *      this produces the dark-edge effect that gives watercolour its halos.
 *
 * Edge handling: clamped (nothing leaves the grid).
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.grid, 'core.js + grid.js must load before pigment_layer.js');

  const PL = (PS.pigmentLayer = {});

  // ---------------------------------------------------------------------------
  // deposit() — apply a brush deposit mask. Both fields are added to.
  //
  // `depositMask` is the per-cell mass added by the most recent brush stamp
  // (units are arbitrary but consistent; tune by scaling the brush
  // amplitude). After depositing we usually clear the mask back to zero.
  // ---------------------------------------------------------------------------

  PL.deposit = function (suspended, water, depositMask) {
    PS.assert(suspended.length === water.length && water.length === depositMask.length,
      'deposit: field length mismatch');
    for (let i = 0; i < suspended.length; i++) {
      // Pigment carried into the water layer.
      suspended[i] += depositMask[i];
    }
    // The brush wrote water + pigment into separate fields; this function
    // intentionally does NOT clear depositMask -- the caller does that
    // explicitly so they can also clear the matching water buffer.
  };

  // ---------------------------------------------------------------------------
  // advect() — semi-Lagrangian back-trace.
  //
  // For each output cell (i,j), trace backwards along the velocity to find
  // where the pigment was one timestep ago, then bilinearly sample. This is
  // unconditionally stable for any dt (Stam 1999) which is what we want for
  // a watercolour sim where fluid speeds vary wildly.
  //
  // The cost is some numerical diffusion, which actually looks watercolour-y
  // (pigment naturally spreads), so it's a feature here, not a bug.
  // ---------------------------------------------------------------------------

  PL.advect = function (input, output, u, v, dt, w, h) {
    const sample = PS.grid.sampleBilinear;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        // Velocity is in cells/second; multiply by dt to get displacement.
        const px = x - u[i] * dt;
        const py = y - v[i] * dt;
        output[i] = sample(input, w, h, px, py);
      }
    }
  };

  // ---------------------------------------------------------------------------
  // settle() — move some suspended pigment onto the paper.
  //
  // The settling rate depends on:
  //   - pigment density (heavier pigments settle faster)
  //   - local water depth (low water = pigment is more concentrated, settles)
  //   - the user-controlled `settling` rate (a global multiplier)
  //
  // Implementation: simple per-cell mass transfer. We never settle more than
  // exists in suspension, and we never go negative.
  // ---------------------------------------------------------------------------

  PL.settle = function (suspended, deposited, water, dt, settling, density) {
    const k = settling * density;
    for (let i = 0; i < suspended.length; i++) {
      // "Driver": more settling when water is shallow (pigment crowded) and
      // when there's pigment to settle. We use 1/(water+eps) as a crude
      // crowding term clamped to a sensible max so we don't spike.
      const wdepth = water[i];
      const drive = wdepth > 1e-3 ? 1 / (wdepth + 0.5) : 1.5;
      let amt = suspended[i] * k * drive * dt;
      if (amt > suspended[i]) amt = suspended[i];
      if (amt < 0) amt = 0;
      suspended[i] -= amt;
      deposited[i] += amt;
    }
  };

  // ---------------------------------------------------------------------------
  // lift() — re-suspend deposited pigment when fresh water arrives. The
  // reverse of settle. The lift rate depends on water depth: only enough
  // water to wet the cell can lift any pigment.
  // ---------------------------------------------------------------------------

  PL.lift = function (suspended, deposited, water, dt, liftRate) {
    for (let i = 0; i < deposited.length; i++) {
      const w = water[i];
      if (w < 0.05) continue;          // no water -> nothing to lift
      let amt = deposited[i] * liftRate * w * dt;
      if (amt > deposited[i]) amt = deposited[i];
      if (amt < 0) amt = 0;
      deposited[i] -= amt;
      suspended[i] += amt;
    }
  };

  // ---------------------------------------------------------------------------
  // edgeMigrate() — Curtis-style "outward velocity" toward dryer cells.
  //
  // Where the water layer is evaporating quickly, surface tension and
  // capillary action drag pigment from wetter cells toward dryer ones. The
  // result is that pigment piles up at the perimeter as a stroke dries —
  // the halo / dark-edge effect.
  //
  // We approximate this by treating the negative gradient of `water` as a
  // pseudo-velocity for the suspended field. Strength controls the magnitude.
  // This is a much simpler model than full Marangoni flow (advanced track)
  // but visually convincing.
  // ---------------------------------------------------------------------------

  PL.edgeMigrate = function (suspended, suspendedNext, water, dt, strength, w, h) {
    const sample = PS.grid.sampleBilinear;
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        // Central differences for water gradient. Edges use one-sided.
        const left  = x > 0     ? water[i - 1]   : water[i];
        const right = x < w - 1 ? water[i + 1]   : water[i];
        const up    = y > 0     ? water[i - w]   : water[i];
        const down  = y < h - 1 ? water[i + w]   : water[i];
        // Velocity points from wet to dry => from high-water to low-water
        // means -gradient(water).
        const vx = (left - right) * 0.5 * strength;
        const vy = (up - down) * 0.5 * strength;
        const px = x - vx * dt;
        const py = y - vy * dt;
        suspendedNext[i] = sample(suspended, w, h, px, py);
      }
    }
  };

})();
