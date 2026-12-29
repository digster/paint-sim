/* =============================================================================
 * lib/advanced/aniso.js — anisotropic (fibre-aligned) diffusion on the CPU.
 *
 * The readable reference for shaders/wgsl/paper_diffuse_aniso.wgsl and its GLSL
 * twin: same flows, same signs, same boundary rule. Tests compare the three,
 * and advanced chapter 08 runs this one when no GPU backend is available.
 *
 * Public surface:
 *   PS.aniso.step(src, dst, fibre, w, h, dPar, dPer, dt)
 *     fibre: interleaved unit vectors (x, y), y pointing DOWN like the grid
 *   PS.aniso.stableDt(dPar, dPer, dt) -> the largest safe step that is <= dt
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before advanced/aniso.js');

  const A = (PS.aniso = {});

  // Explicit diffusion explodes when one step moves more than the difference
  // between neighbours. For this stencil the worst pattern is a checkerboard,
  // which needs 2 * dt * (dPar + dPer) <= 1. We stay 5% inside the limit.
  A.stableDt = function (dPar, dPer, dt) {
    const total = dPar + dPer;
    return total > 0 ? Math.min(dt, 0.475 / total) : dt;
  };

  // ---------------------------------------------------------------------------
  // One step of  dc/dt = ∇·(D ∇c).
  //
  // D changes from cell to cell because the fibres curve, so it has to stay
  // INSIDE the divergence. The shortcut D : ∇∇c (one stencil per cell, weighted
  // by that cell's own D) is only right for straight fibres; where they bend it
  // creates and destroys ink. So we compute the flow through each cell wall,
  // with D averaged between the two sides, and let neighbours trade.
  //
  //     flow through the wall between c and e:
  //       Dxx · (e - c)                     straight across
  //     + Dxy · (slope along the wall)      fibres that cross it at an angle
  // ---------------------------------------------------------------------------

  A.step = function (src, dst, fibre, w, h, dPar, dPer, dt) {
    const extra = dPar - dPer;                 // D = dPer · I + extra · f fᵀ
    dst.set(src);
    for (let y = 0; y < h; y++) {
      // Rows above and below, clamped: the page edge acts like a mirror.
      const up = (y > 0 ? y - 1 : y) * w, mid = y * w, down = (y < h - 1 ? y + 1 : y) * w;
      for (let x = 0; x < w; x++) {
        const i = mid + x;
        const l = x > 0 ? x - 1 : x, r = x < w - 1 ? x + 1 : x;
        const fx = fibre[2 * i], fy = fibre[2 * i + 1];
        if (x < w - 1) {
          const j = i + 1, gx = fibre[2 * j], gy = fibre[2 * j + 1];
          const Dxx = dPer + 0.5 * extra * (fx * fx + gx * gx);
          const Dxy = 0.5 * extra * (fx * fy + gx * gy);
          const along = 0.25 * (src[down + x] + src[down + r] - src[up + x] - src[up + r]);
          const q = dt * (Dxx * (src[j] - src[i]) + Dxy * along);
          dst[i] += q; dst[j] -= q;
        }
        if (y < h - 1) {
          const j = i + w, gx = fibre[2 * j], gy = fibre[2 * j + 1];
          const Dyy = dPer + 0.5 * extra * (fy * fy + gy * gy);
          const Dxy = 0.5 * extra * (fx * fy + gx * gy);
          const along = 0.25 * (src[mid + r] + src[down + r] - src[mid + l] - src[down + l]);
          const q = dt * (Dyy * (src[j] - src[i]) + Dxy * along);
          dst[i] += q; dst[j] -= q;
        }
      }
    }
  };

})();
