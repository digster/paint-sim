/* =============================================================================
 * lib/capillary.js — water diffusion through paper.
 *
 * Watercolour paper is a sponge. When water lands on a dry section, capillary
 * action pulls it sideways into the surrounding fibres. This is the *only*
 * thing that makes wet-on-wet behave the way it does: the pigment is carried
 * along by the spreading water front.
 *
 * We model capillary spread as a per-cell diffusion of the `water` field
 * weighted by the paper's `absorbency` field. Higher absorbency => faster
 * spread. Cells with no water do nothing.
 *
 * This is intentionally simpler than full Darcy flow. It captures the bulk
 * effect (spread, stop at dry, run faster on absorbent paper) without the
 * complexity. Chapter 07 demonstrates it directly.
 *
 * Public surface:
 *   PS.capillary.step(water, waterNext, absorbency, w, h, dt, rate)
 *      Diffuses `water` into `waterNext` based on `absorbency`. Pure
 *      five-point Laplacian smoothing weighted by the local absorbency.
 *
 *   PS.capillary.evaporate(water, dt, rate)
 *      Subtracts a small amount per timestep so that water dries up over
 *      time. Used together with edge-migration to get edge-darkening.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.grid, 'core.js + grid.js must load before capillary.js');

  const C = (PS.capillary = {});

  // ---------------------------------------------------------------------------
  // step() — explicit 5-point diffusion. Stable for `rate * dt < 0.25` (CFL
  // for the 2D heat equation with grid spacing 1). We clamp the effective
  // coefficient to that range so the slider can't blow up the sim.
  // ---------------------------------------------------------------------------

  C.step = function (water, waterNext, absorbency, w, h, dt, rate) {
    // Effective diffusion coefficient per cell pair. We multiply by the
    // *minimum* of the two cells' absorbencies so a wet cell next to a
    // perfectly dry, non-absorbent boundary doesn't bleed into it.
    const k = PS.clamp(rate * dt, 0, 0.24);

    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const cur = water[i];
        const a = absorbency[i];

        const left  = x > 0     ? water[i - 1] : cur;
        const right = x < w - 1 ? water[i + 1] : cur;
        const up    = y > 0     ? water[i - w] : cur;
        const down  = y < h - 1 ? water[i + w] : cur;

        // Per-edge absorbency weighting (min of both cells).
        const aL = x > 0     ? Math.min(a, absorbency[i - 1]) : 0;
        const aR = x < w - 1 ? Math.min(a, absorbency[i + 1]) : 0;
        const aU = y > 0     ? Math.min(a, absorbency[i - w]) : 0;
        const aD = y < h - 1 ? Math.min(a, absorbency[i + w]) : 0;

        const lap = aL * (left - cur) + aR * (right - cur)
                  + aU * (up - cur)   + aD * (down - cur);

        waterNext[i] = cur + k * lap;
      }
    }
  };

  // ---------------------------------------------------------------------------
  // evaporate() — uniform decay. Slow (so a stroke takes seconds to dry, not
  // milliseconds). Tiny additive epsilon-like floor to avoid tiny non-zero
  // residuals lingering forever.
  // ---------------------------------------------------------------------------

  C.evaporate = function (water, dt, rate) {
    const drop = rate * dt;
    for (let i = 0; i < water.length; i++) {
      const v = water[i] - drop;
      water[i] = v < 1e-4 ? 0 : v;
    }
  };

})();
