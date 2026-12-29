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
 * Dry paper resists. Fibres only pass water on once they hold enough of it, so
 * the front halts when the film behind it gets thin. That threshold is what
 * separates wet-on-dry (a crisp edge) from wet-on-wet (a feathered one).
 *
 * This is intentionally simpler than full Darcy flow. It captures the bulk
 * effect (spread, stop at dry, run faster on absorbent paper) without the
 * complexity. Chapter 07 demonstrates it directly.
 *
 * Public surface:
 *   PS.capillary.step(field, next, absorbency, w, h, dt, rate, carrier)
 *      Diffuses `field` into `next`: a five-point Laplacian weighted by the
 *      absorbency on both sides of each cell wall.
 *      Without `carrier`, `field` is the water itself and the front rule above
 *      applies. With `carrier` (the water field), `field` is something the
 *      water carries, like pigment, and only moves between two wet cells.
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

  const DRY = 1e-3;        // below this a cell counts as dry
  const FRONT = 0.2;       // a cell needs this much water to wet a dry neighbour

  // Can anything cross the wall between cells holding `a` and `b` water? The
  // answer is the same from both sides, which is what conserves the total.
  function open(a, b, carried) {
    const lo = a < b ? a : b;
    if (lo > DRY) return true;
    return !carried && (a > b ? a : b) > FRONT;
  }

  C.step = function (field, next, absorbency, w, h, dt, rate, carrier) {
    // Effective diffusion coefficient per cell pair. We multiply by the
    // *minimum* of the two cells' absorbencies so a wet cell next to a
    // non-absorbent one doesn't bleed into it.
    const k = PS.clamp(rate * dt, 0, 0.24);
    const wet = carrier || field;
    const carried = !!carrier;

    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const cur = field[i];
        const a = absorbency[i];
        const here = wet[i];
        let lap = 0;
        if (x > 0 && open(here, wet[i - 1], carried)) {
          lap += Math.min(a, absorbency[i - 1]) * (field[i - 1] - cur);
        }
        if (x < w - 1 && open(here, wet[i + 1], carried)) {
          lap += Math.min(a, absorbency[i + 1]) * (field[i + 1] - cur);
        }
        if (y > 0 && open(here, wet[i - w], carried)) {
          lap += Math.min(a, absorbency[i - w]) * (field[i - w] - cur);
        }
        if (y < h - 1 && open(here, wet[i + w], carried)) {
          lap += Math.min(a, absorbency[i + w]) * (field[i + w] - cur);
        }
        next[i] = cur + k * lap;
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
