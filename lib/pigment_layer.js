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
 * Operations (each one only MOVES pigment, so the total never changes):
 *
 *   advect(input, output, u, v, dt, w, h)
 *      Carry suspended pigment along with the flow.
 *
 *   settle(suspended, deposited, water, dt, rate, density, paperHeight, granulation)
 *      Suspended -> deposited. Faster for dense pigments and shallow water.
 *      The last two arguments are optional and make pigment prefer valleys.
 *
 *   lift(suspended, deposited, water, dt, liftRate)
 *      Deposited -> suspended, where there is enough water. The reverse of
 *      settle: re-wetting a dried wash loosens some of it.
 *
 *   edgeMigrate(suspended, suspendedNext, water, dt, strength, w, h)
 *      Push suspended pigment toward the rim of the wet area, which produces
 *      the dark outline of a dried stroke.
 *
 * The brush writes into `suspended` directly (see lib/brush.js).
 *
 * Edge handling: closed (nothing leaves the grid).
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.grid, 'core.js + grid.js must load before pigment_layer.js');

  const PL = (PS.pigmentLayer = {});

  // ---------------------------------------------------------------------------
  // advect() — pigment is a mass, so it moves with the same conservative step
  // as the water that carries it. See PS.grid.transport for how and why.
  // ---------------------------------------------------------------------------

  PL.advect = function (input, output, u, v, dt, w, h) {
    PS.grid.transport(input, output, u, v, dt, w, h);
  };

  // ---------------------------------------------------------------------------
  // settle() — move some suspended pigment onto the paper.
  //
  // The settling rate depends on:
  //   - pigment density (heavier pigments settle faster)
  //   - local water depth (low water = pigment is more concentrated, settles)
  //   - the user-controlled `rate` (a global multiplier)
  //   - optionally the paper: heavy grains roll into valleys. The bias is
  //         1 + 2 * (0.5 - height) * granulation
  //     which is 1 on average paper height. Strong granulation on a high peak
  //     would make it negative, i.e. pull dry pigment back off the paper, so it
  //     stops at zero. The bias only applies while the cell is wet: grains need
  //     water to roll in. Once it dries, whatever is there stays there.
  // ---------------------------------------------------------------------------

  PL.settle = function (suspended, deposited, water, dt, rate, density, paperHeight, granulation) {
    const k = rate * density * dt;
    const g = paperHeight ? 2 * (granulation || 0) : 0;
    for (let i = 0; i < suspended.length; i++) {
      const s = suspended[i];
      if (s === 0) continue;
      // More settling when water is shallow and the pigment is crowded. The
      // 0.5 keeps the term bounded as the water disappears.
      const wdepth = water[i];
      const wet = wdepth > 1e-3;
      let part = k * (wet ? 1 / (wdepth + 0.5) : 1.5);
      if (wet && g !== 0) part *= Math.max(0, 1 + (0.5 - paperHeight[i]) * g);
      // Never move more than there is. The last trace goes in one piece, so
      // a drying page reaches a true standstill instead of creeping forever.
      const amt = part >= 1 || (s < 1e-6 && part > 0) ? s : s * part;
      suspended[i] = s - amt;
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
  // edgeMigrate() — the dark rim of a drying stroke.
  //
  // A stroke is thinnest at its edge, so the edge dries first. Water flows
  // outward to replace what evaporated there and brings pigment along. We
  // approximate that by pushing pigment down the slope of the water surface,
  // from deep cells to shallow ones.
  //
  // Three details make it a rim rather than a blur:
  //   - The push is a flux through cell walls, so pigment that arrives at the
  //     edge has really left the middle.
  //   - Pigment cannot cross into a dry cell. It has nothing to float in there,
  //     so it piles up just inside the waterline.
  //   - The drift slows down in deep water. The same evaporation has to drag a
  //     taller column along, so most of the movement happens near the thin
  //     edge and late in the drying. Without this the middle of a stroke is
  //     swept completely clean.
  //
  // This is much simpler than the real evaporation-driven flow (advanced
  // chapter 10), but it gives the same picture.
  // ---------------------------------------------------------------------------

  const EDGE_GAIN = 25;        // maps the 0..20 slider range to a useful speed
  const SLOW_DEPTH = 0.3;      // film depth at which the drift has dropped to half
  const MAX_SHARE = 0.2;       // most of a cell that may cross one wall per step
  const WET = 1e-3;

  PL.edgeMigrate = function (suspended, suspendedNext, water, dt, strength, w, h) {
    suspendedNext.set(suspended);
    const k = strength * EDGE_GAIN * dt;
    if (k <= 0) return;

    function acrossWall(i, j) {
      const wi = water[i], wj = water[j];
      if (wi <= WET || wj <= WET) return;
      const deep = (wi + wj) / (2 * SLOW_DEPTH);
      let share = (wi - wj) * k / (1 + deep * deep);   // > 0: from i to j
      if (share > MAX_SHARE) share = MAX_SHARE;
      else if (share < -MAX_SHARE) share = -MAX_SHARE;
      const q = share * (share > 0 ? suspended[i] : suspended[j]);
      suspendedNext[i] -= q;
      suspendedNext[j] += q;
    }

    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (x < w - 1) acrossWall(i, i + 1);
        if (y < h - 1) acrossWall(i, i + w);
      }
    }
  };

})();
