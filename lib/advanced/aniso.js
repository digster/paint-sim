/* =============================================================================
 * lib/advanced/aniso.js — anisotropic (fibre-aligned) diffusion on the CPU.
 *
 * The readable reference for shaders/wgsl/paper_diffuse_aniso.wgsl and its GLSL
 * twin: same stencil, same signs, same boundary rule. Tests compare the three,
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

  A.step = function (src, dst, fibre, w, h, dPar, dPer, dt) {
    for (let y = 0; y < h; y++) {
      const up = (y > 0 ? y - 1 : y) * w;
      const mid = y * w;
      const down = (y < h - 1 ? y + 1 : y) * w;
      for (let x = 0; x < w; x++) {
        const l = x > 0 ? x - 1 : x;
        const r = x < w - 1 ? x + 1 : x;
        const c = src[mid + x];
        const fx = fibre[2 * (mid + x)], fy = fibre[2 * (mid + x) + 1];

        // D = dPar * f f^T + dPer * (I - f f^T)
        const Dxx = dPar * fx * fx + dPer * (1 - fx * fx);
        const Dyy = dPar * fy * fy + dPer * (1 - fy * fy);
        const Dxy = (dPar - dPer) * fx * fy;

        const dxx = src[mid + r] - 2 * c + src[mid + l];
        const dyy = src[down + x] - 2 * c + src[up + x];
        // Mixed derivative with y pointing down: the (+x, +y) corner is the
        // one below and to the right. Flipping this sign mirrors the tensor
        // and sends the ink across the fibre instead of along it.
        const dxy = (src[down + r] - src[down + l] - src[up + r] + src[up + l]) * 0.25;

        dst[mid + x] = c + dt * (Dxx * dxx + Dyy * dyy + 2 * Dxy * dxy);
      }
    }
  };

})();
