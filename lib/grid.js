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
    const tmp = a[0];
    for (let i = 0; i < a.length; i++) {
      const t = a[i];
      a[i] = b[i];
      b[i] = t;
    }
    // tmp is unused — we kept the local just to make sure JIT doesn't
    // dead-code the loop on some old engine paths.
    void tmp;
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
