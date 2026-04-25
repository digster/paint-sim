/* =============================================================================
 * lib/render.js — composite paper + pigment layers into ImageData via K-M.
 *
 * The visible pixel is the result of:
 *   1. start with the paper colour (modulated by paper height for texture).
 *   2. for each pigment layer, composite it over the running result using
 *      a finite-thickness Kubelka-Munk reflectance composite.
 *   3. add a small "wet sheen" that brightens cells with water on top.
 *
 * Units:
 *   - layer "thickness" is the deposited pigment mass at that cell. We pass
 *     it directly as KM thickness, scaled by a constant so the visible range
 *     of slider values matches "useful" thickness.
 *   - water depth modulates a sheen factor only; it doesn't change the K-M
 *     reflectance directly. (Water *does* slightly alter perceived colour in
 *     real life — wet paper looks darker — and the advanced rendering
 *     pipeline models that. Here we keep it simple.)
 *
 * Public surface:
 *   PS.render.composite({ paper, layers, water, w, h }, imageData, opts)
 *     paper: { height, baseColor }
 *     layers: [{ pigment, deposited, suspended }] -- each .pigment is a
 *             palette entry with K, S triples; deposited and suspended are
 *             Float32 fields (length w*h).
 *     water:  Float32 field (optional; if absent, no sheen).
 *     opts:   { thicknessScale, sheenStrength }
 *
 * Performance: per pixel we evaluate K-M for each layer, which is O(layers
 * * 3 channels) per cell. At 256² with 4 layers that's ~786k ops — easily
 * 60fps on the CPU even without SIMD.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.km && PS.color, 'core, color, km must load before render.js');

  const R = (PS.render = {});

  // KM constants (kept local to avoid repeated property lookups in the hot
  // pixel loop).
  const EPS = 1e-6;

  // ---------------------------------------------------------------------------
  // composite() — main entry. Writes RGBA into imageData.data.
  //
  // We do all the math in linear-light, then encode to sRGB on the way out.
  // ---------------------------------------------------------------------------

  R.composite = function (scene, imageData, opts) {
    opts = opts || {};
    const w = scene.w;
    const h = scene.h;
    const paper = scene.paper;
    const layers = scene.layers || [];
    const water = scene.water;
    const tScale = opts.thicknessScale != null ? opts.thicknessScale : 4.0;
    const sheen = opts.sheenStrength != null ? opts.sheenStrength : 0.18;

    const data = imageData.data;
    const baseR = paper.baseColor[0];
    const baseG = paper.baseColor[1];
    const baseB = paper.baseColor[2];

    // Pre-convert paper base colour to linear once.
    const baseLR = PS.color.srgbToLinear(baseR);
    const baseLG = PS.color.srgbToLinear(baseG);
    const baseLB = PS.color.srgbToLinear(baseB);

    let i = 0, p = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++, p += 4) {
        // Paper texture modulation in linear light.
        const ph = paper.height[i];
        const tex = 0.78 + 0.22 * ph;
        let lr = baseLR * tex;
        let lg = baseLG * tex;
        let lb = baseLB * tex;

        // Composite each pigment layer with its (suspended + deposited)
        // mass as the thickness. Suspended pigment contributes too — it
        // sits in the water layer above the paper, but visually it stains
        // the same way.
        for (let l = 0; l < layers.length; l++) {
          const L = layers[l];
          const mass = (L.suspended[i] + L.deposited[i]) * tScale;
          if (mass < 1e-4) continue;
          // Inline KM finite-thickness composite per channel (faster than
          // calling PS.km.compositeOver because we stay in linear-light).
          const K = L.pigment.K;
          const S = L.pigment.S;
          // Channel R
          {
            const k = K[0], s = Math.max(S[0], EPS);
            const a = (k + s) / s;
            const b = Math.sqrt(Math.max(a * a - 1, EPS));
            const x2 = b * s * mass;
            const ex = Math.exp(x2);
            const enx = 1 / ex;
            const coth = (ex + enx) / (ex - enx + EPS);
            const denom = a - lr + b * coth;
            lr = denom !== 0 ? (1 - lr * (a - b * coth)) / denom : lr;
            if (lr < 0) lr = 0; else if (lr > 1) lr = 1;
          }
          // Channel G
          {
            const k = K[1], s = Math.max(S[1], EPS);
            const a = (k + s) / s;
            const b = Math.sqrt(Math.max(a * a - 1, EPS));
            const x2 = b * s * mass;
            const ex = Math.exp(x2);
            const enx = 1 / ex;
            const coth = (ex + enx) / (ex - enx + EPS);
            const denom = a - lg + b * coth;
            lg = denom !== 0 ? (1 - lg * (a - b * coth)) / denom : lg;
            if (lg < 0) lg = 0; else if (lg > 1) lg = 1;
          }
          // Channel B
          {
            const k = K[2], s = Math.max(S[2], EPS);
            const a = (k + s) / s;
            const b = Math.sqrt(Math.max(a * a - 1, EPS));
            const x2 = b * s * mass;
            const ex = Math.exp(x2);
            const enx = 1 / ex;
            const coth = (ex + enx) / (ex - enx + EPS);
            const denom = a - lb + b * coth;
            lb = denom !== 0 ? (1 - lb * (a - b * coth)) / denom : lb;
            if (lb < 0) lb = 0; else if (lb > 1) lb = 1;
          }
        }

        // Wet sheen: slightly brighten + de-saturate where there's water.
        if (water) {
          const wd = water[i];
          if (wd > 1e-4) {
            const k = sheen * Math.min(1, wd);
            // Blend toward a neutral lighter tone (paper colour scaled).
            const sR = baseLR;
            const sG = baseLG;
            const sB = baseLB;
            lr = lr + (sR - lr) * k * 0.15;
            lg = lg + (sG - lg) * k * 0.15;
            lb = lb + (sB - lb) * k * 0.15;
          }
        }

        // Encode to sRGB for display.
        const sr = PS.color.linearToSrgb(lr);
        const sg = PS.color.linearToSrgb(lg);
        const sb = PS.color.linearToSrgb(lb);
        data[p]     = (sr * 255 + 0.5) | 0;
        data[p + 1] = (sg * 255 + 0.5) | 0;
        data[p + 2] = (sb * 255 + 0.5) | 0;
        data[p + 3] = 255;
      }
    }
  };

})();
