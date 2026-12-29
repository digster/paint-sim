/* =============================================================================
 * lib/grid.js — Float32Array "fields" for the simulation.
 *
 * Almost everything in the simulation is a 2D scalar field (water height,
 * pigment concentration, paper height, etc.). We store them as flat
 * Float32Arrays of length w*h with row-major indexing (`y * w + x`).
 *
 * Why Float32Array, not regular arrays:
 *   - Tight memory layout (4 bytes per cell, predictable).
 *   - JIT can keep loops in monomorphic numeric code paths -> ~10-50x faster
 *     than `Array` for the inner sim loops.
 *   - Easy hand-off to ImageData / WebGL textures without re-packing.
 *
 * Conventions:
 *   - Coordinates are floats; `sampleBilinear` snaps internally.
 *   - Boundary policy is *clamp* (sampling outside reads the nearest edge
 *     pixel). Wrap-around is wrong for paper sims (paint shouldn't teleport).
 *
 * Public surface:
 *   PS.grid.create(w, h)              -> new Float32Array(w*h), zero-filled
 *   PS.grid.clone(src)
 *   PS.grid.copy(src, dst)
 *   PS.grid.swap(a, b)                -- swap two same-length arrays in place
 *   PS.grid.sampleBilinear(field, w, h, x, y)
 *   PS.grid.transport(input, output, u, v, dt, w, h)
 *                                     -- move a mass field without losing any
 *   PS.grid.resample(field, w, h, W, H) -> new field at another size (bilinear)
 *   PS.grid.anyAbove(field, eps)      -- true if any cell exceeds eps
 *   PS.grid.fill(field, value)
 *   PS.grid.add(dst, src, scale)      -- dst += src * scale, element-wise
 *   PS.grid.scale(dst, k)
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before grid.js');

  const G = (PS.grid = {});

  // ---------------------------------------------------------------------------
  // Allocation helpers. Float32Array(n) is zero-initialised by the runtime
  // so we don't need to fill explicitly.
  // ---------------------------------------------------------------------------

  G.create = function (w, h) {
    PS.assert(w > 0 && h > 0, 'grid.create: invalid dimensions');
    return new Float32Array(w * h);
  };

  G.clone = function (src) {
    const out = new Float32Array(src.length);
    out.set(src);
    return out;
  };

  G.copy = function (src, dst) {
    PS.assert(src.length === dst.length, 'grid.copy: length mismatch');
    dst.set(src);
  };

  // In-place swap. Float32Array can't swap reference like a regular variable
  // — callers usually keep two named buffers and rotate them. This helper
  // copies a -> tmp -> b, etc., when the caller needs identity rather than
  // a reference flip.
  //
  // Note: most sim loops use a "front buffer / back buffer" pattern with
  // local references; that doesn't need this helper. Keep this for the cases
  // where a function takes a long-lived field and must update it in-place.
  G.swap = function (a, b) {
    PS.assert(a.length === b.length, 'grid.swap: length mismatch');
    for (let i = 0; i < a.length; i++) {
      const t = a[i];
      a[i] = b[i];
      b[i] = t;
    }
  };

  // ---------------------------------------------------------------------------
  // Bilinear sampling with clamp-to-edge. Used by semi-Lagrangian advection
  // and by anything that needs sub-pixel reads (paper sampling under a tilted
  // brush, etc.).
  // ---------------------------------------------------------------------------

  G.sampleBilinear = function (field, w, h, x, y) {
    // Clamp into the valid index range. We allow exactly w-1 / h-1 so that
    // edge pixels are reachable.
    const cx = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
    const cy = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const x1 = x0 + 1 < w ? x0 + 1 : x0;
    const y1 = y0 + 1 < h ? y0 + 1 : y0;
    const fx = cx - x0;
    const fy = cy - y0;
    const a = field[y0 * w + x0];
    const b = field[y0 * w + x1];
    const c = field[y1 * w + x0];
    const d = field[y1 * w + x1];
    const ab = a + (b - a) * fx;
    const cd = c + (d - c) * fx;
    return ab + (cd - ab) * fy;
  };

  // ---------------------------------------------------------------------------
  // transport() — conservative advection for anything that is a MASS: water,
  // pigment. (Velocity is not a mass; it uses semi-Lagrangian sampling.)
  //
  // Semi-Lagrangian advection asks each cell "where did my value come from?"
  // and copies it. Nothing stops two cells copying the same source, or no cell
  // copying it at all, so the total drifts: wherever the flow spreads out, mass
  // is invented. That ruins a paint sim, where the total is the paint.
  //
  // The flux form looks at the walls BETWEEN cells instead:
  //
  //        cell i      | wall |     cell i+1
  //       loses q  ----------------->  gains q
  //
  // Whatever leaves one cell enters its neighbour, so the total is exact by
  // construction. The amount comes from the upstream ("donor") cell, which
  // keeps it stable. There is no wall at the page edge, so nothing leaks out.
  // ---------------------------------------------------------------------------

  // Work buffers, allocated once per grid size and reused.
  const scratch = {};
  function scratchFor(n) {
    if (!scratch[n]) scratch[n] = { limit: new Float32Array(n), swap: new Float32Array(n) };
    return scratch[n];
  }

  G.transport = function (input, output, u, v, dt, w, h) {
    const n = w * h;
    const work = scratchFor(n);

    // Substep so that nothing crosses more than about half a cell at a time.
    // The cap bounds the cost; past it the limiter below still keeps the
    // result positive and exact in total, just slower than the true flow.
    let fastest = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.abs(u[i]), b = Math.abs(v[i]);
      if (a > fastest) fastest = a;
      if (b > fastest) fastest = b;
    }
    const steps = Math.min(12, Math.max(1, Math.ceil(fastest * dt / 0.5)));
    const k = 0.5 * dt / steps;            // 0.5: a wall's velocity is the mean of its two cells

    let src = input;
    for (let s = 0; s < steps; s++) {
      if (s > 0) { work.swap.set(output); src = work.swap; }
      transportOnce(src, output, work.limit, u, v, k, w, h);
    }
  };

  function transportOnce(src, out, limit, u, v, k, w, h) {
    // Pass 1: how much of each cell wants to leave? If more than all of it,
    // scale every outgoing flux down so the cell empties but never goes
    // negative.
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        let leaving = 0;
        if (x < w - 1) { const q = u[i] + u[i + 1]; if (q > 0) leaving += q; }
        if (x > 0)     { const q = u[i] + u[i - 1]; if (q < 0) leaving -= q; }
        if (y < h - 1) { const q = v[i] + v[i + w]; if (q > 0) leaving += q; }
        if (y > 0)     { const q = v[i] + v[i - w]; if (q < 0) leaving -= q; }
        leaving *= k;
        limit[i] = src[i] * k * (leaving > 1 ? 1 / leaving : 1);
        out[i] = src[i];
      }
    }
    // Pass 2: move mass across each wall once.
    i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        if (x < w - 1) {
          const vel = u[i] + u[i + 1];
          const q = vel * limit[vel > 0 ? i : i + 1];
          out[i] -= q; out[i + 1] += q;
        }
        if (y < h - 1) {
          const vel = v[i] + v[i + w];
          const q = vel * limit[vel > 0 ? i : i + w];
          out[i] -= q; out[i + w] += q;
        }
      }
    }
    // Float32 rounding can leave an emptied cell a hair below zero.
    for (i = 0; i < out.length; i++) if (out[i] < 0) out[i] = 0;
  }

  // Same picture on a different grid. Sample positions line up cell CENTRES, so
  // the result is not shifted by half a cell.
  G.resample = function (field, w, h, W, H) {
    const out = G.create(W, H);
    const sx = w / W, sy = h / H;
    let i = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++, i++) {
        out[i] = G.sampleBilinear(field, w, h, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5);
      }
    }
    return out;
  };

  // Cheap "is anything still happening?" check, used to let idle demos sleep.
  G.anyAbove = function (field, eps) {
    for (let i = 0; i < field.length; i++) if (field[i] > eps) return true;
    return false;
  };

  // ---------------------------------------------------------------------------
  // Bulk arithmetic — these exist because writing the loops inline in every
  // sim module gets noisy. They're hot paths, so we keep them tight.
  // ---------------------------------------------------------------------------

  G.fill = function (field, value) {
    field.fill(value);
  };

  G.add = function (dst, src, scale) {
    PS.assert(dst.length === src.length, 'grid.add: length mismatch');
    const k = scale == null ? 1 : scale;
    for (let i = 0; i < dst.length; i++) {
      dst[i] += src[i] * k;
    }
  };

  G.scale = function (dst, k) {
    for (let i = 0; i < dst.length; i++) dst[i] *= k;
  };

  // ---------------------------------------------------------------------------
  // Map a field to ImageData. Used by chapters that need to visualise a single
  // field (water height, pigment density) as a heatmap. mapFn(value, ix, iy)
  // returns [r, g, b, a] in 0..255.
  // ---------------------------------------------------------------------------

  G.writeTo = function (field, w, h, imageData, mapFn) {
    PS.assert(imageData.width === w && imageData.height === h, 'grid.writeTo: imageData size mismatch');
    const data = imageData.data;
    let i = 0, p = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++, p += 4) {
        const rgba = mapFn(field[i], x, y);
        data[p] = rgba[0];
        data[p + 1] = rgba[1];
        data[p + 2] = rgba[2];
        data[p + 3] = rgba[3];
      }
    }
  };

})();
