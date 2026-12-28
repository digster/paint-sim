/* =============================================================================
 * lib/render.js — composite paper + pigment layers into ImageData via K-M.
 *
 * The visible pixel is the result of:
 *   1. start with the paper colour (modulated by paper height for texture).
 *   2. MIX all pigments in the cell into one layer: K and S add up in
 *      proportion to mass. Then lay that one layer over the paper with the
 *      finite-thickness Kubelka-Munk formula.
 *   3. add a small "wet sheen" that brightens cells with water on top.
 *
 * Why mix instead of stacking one layer per pigment? Pigments that share a
 * puddle are stirred together. Stacking them would need an order, and the only
 * one available here is their position in the palette, so yellow painted over
 * blue would come out as blue painted over yellow. (Glazes that really are
 * stacked, wash over dry wash, are the subject of advanced chapter 09.)
 *
 * Units:
 *   - pigment mass is used directly as K-M thickness, times thicknessScale.
 *   - water depth modulates a sheen factor only; it doesn't change the K-M
 *     reflectance. (Water *does* darken wet paper in real life; we keep it
 *     simple.)
 *
 * Public surface:
 *   PS.render.composite({ paper, layers, water, w, h }, imageData, opts)
 *     paper: { height, baseColor }
 *     layers: [{ pigment, deposited, suspended }] -- each .pigment is a
 *             palette entry with K, S triples; deposited and suspended are
 *             Float32 fields (length w*h).
 *     water:  Float32 field (optional; if absent, no sheen).
 *     opts:   { thicknessScale, sheenStrength }
 *   PS.render.THICKNESS   -- default thicknessScale, shared with the GPU paths
 *   PS.render.encode(l)   -- linear light -> 0..255 sRGB via lookup table
 *
 * Performance: one K-M evaluation per painted cell, however many pigments are
 * on the page. Empty layers are skipped up front, blank paper skips the K-M
 * step, and the sRGB curve (a pow() per channel) is a table lookup.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.color && PS.grid, 'core, color, grid must load before render.js');

  const R = (PS.render = {});

  const EPS = 1e-6;
  // How much K-M thickness one unit of pigment mass stands for. Low enough that
  // a single wash stays translucent and shows the paper and its own dark rim.
  R.THICKNESS = 0.35;

  // ---------------------------------------------------------------------------
  // sRGB encoding by table. 4096 steps in linear light are fine enough that the
  // 8-bit result is never off by more than one level.
  // ---------------------------------------------------------------------------

  const STEPS = 4096;
  const ENCODE = new Uint8ClampedArray(STEPS + 1);
  for (let i = 0; i <= STEPS; i++) ENCODE[i] = Math.round(PS.color.linearToSrgb(i / STEPS) * 255);

  function encode(l) { return ENCODE[(l <= 0 ? 0 : l >= 1 ? STEPS : l * STEPS + 0.5) | 0]; }
  R.encode = encode;

  // One channel of a finite K-M layer over a substrate. `k` and `s` are already
  // multiplied by the amount of paint. Same formula as PS.km.compositeOver.
  function over(below, k, s) {
    if (s < EPS) s = EPS;
    const a = 1 + k / s;
    const b = Math.sqrt(Math.max(a * a - 1, EPS));
    // coth(x) = (e^2x + 1) / (e^2x - 1), and indistinguishable from 1 once x
    // passes 9. That early exit also keeps the exponential from overflowing.
    const x = b * s;
    let c = b;
    if (x < 9) { const e = Math.exp(2 * x); c = b * (e + 1) / (e - 1); }
    return (1 - below * (a - c)) / (a - below + c);
  }

  // ---------------------------------------------------------------------------
  // composite() — main entry. Writes RGBA into imageData.data. All the math is
  // in linear light; we encode to sRGB on the way out.
  // ---------------------------------------------------------------------------

  R.composite = function (scene, imageData, opts) {
    opts = opts || {};
    const n = scene.w * scene.h;
    const height = scene.paper.height;
    const water = scene.water;
    const scale = opts.thicknessScale != null ? opts.thicknessScale : R.THICKNESS;
    const sheen = (opts.sheenStrength != null ? opts.sheenStrength : 0.18) * 0.15;
    const data = imageData.data;

    // Most of the palette is usually unused; find the pigments that are not.
    const layers = (scene.layers || []).filter(function (L) {
      return PS.grid.anyAbove(L.suspended, EPS) || PS.grid.anyAbove(L.deposited, EPS);
    });
    const count = layers.length;
    // Unpack once. Reading L.pigment.K[0] for every pixel costs more than the
    // arithmetic it feeds.
    const sus = layers.map(function (L) { return L.suspended; });
    const dep = layers.map(function (L) { return L.deposited; });
    const kS = new Float64Array(count * 6);
    layers.forEach(function (L, l) { kS.set(L.pigment.K, l * 6); kS.set(L.pigment.S, l * 6 + 3); });

    const baseR = PS.color.srgbToLinear(scene.paper.baseColor[0]);
    const baseG = PS.color.srgbToLinear(scene.paper.baseColor[1]);
    const baseB = PS.color.srgbToLinear(scene.paper.baseColor[2]);

    for (let i = 0, p = 0; i < n; i++, p += 4) {
      // Paper texture modulation in linear light.
      const tex = 0.78 + 0.22 * height[i];
      let r = baseR * tex;
      let g = baseG * tex;
      let b = baseB * tex;

      // Mix: K and S of the cell are mass-weighted sums over its pigments.
      // Suspended pigment counts too. It floats above the paper, but it colours
      // the light the same way.
      let kr = 0, kg = 0, kb = 0, sr = 0, sg = 0, sb = 0, total = 0;
      for (let l = 0, j = 0; l < count; l++, j += 6) {
        const m = (sus[l][i] + dep[l][i]) * scale;
        if (m < EPS) continue;
        kr += m * kS[j];     kg += m * kS[j + 1]; kb += m * kS[j + 2];
        sr += m * kS[j + 3]; sg += m * kS[j + 4]; sb += m * kS[j + 5];
        total += m;
      }
      if (total > 1e-5) {
        r = over(r, kr, sr);
        g = over(g, kg, sg);
        b = over(b, kb, sb);
      }

      // Wet sheen: nudge toward the paper colour where there's water on top.
      if (water && water[i] > 1e-4) {
        const k = sheen * Math.min(1, water[i]);
        r += (baseR - r) * k;
        g += (baseG - g) * k;
        b += (baseB - b) * k;
      }

      data[p] = encode(r);
      data[p + 1] = encode(g);
      data[p + 2] = encode(b);
      data[p + 3] = 255;
    }
  };

})();
