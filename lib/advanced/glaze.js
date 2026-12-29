/* =============================================================================
 * lib/advanced/glaze.js — ordered layers of dry paint in every cell.
 *
 * The paint apps mix all pigments in a cell, which is right for paint that is
 * wet at the same time. A glaze is different: a thin wash over paint that has
 * already DRIED. The layers stay separate, and the light passes through them
 * one after the other, so the order matters.
 *
 * Every cell holds a small stack, bottom to top. An entry is a pigment and an
 * amount, plus the number of the wash it belongs to: paint from the same wash
 * lands in the same entry, a new wash starts a new one.
 *
 *     cell 1234:   wash 1  Hansa Yellow     0.60      <- bottom, on the paper
 *                  wash 2  Ultramarine      0.25      <- top
 *
 * Storage is flat typed arrays, MAX entries per cell, which is also how it
 * would look in a GPU storage buffer.
 *
 * Public surface:
 *   PS.glaze.create(w, h, pigments, paper) -> stack
 *     pigments: spectral palette;  paper: from PS.paper.generate
 *   PS.glaze.add(stack, cell, pigment, mass, wash)
 *   PS.glaze.lift(stack, cell, amount)       -> mass removed, top layer first
 *   PS.glaze.colour(stack, cell, mixed)      -> linear sRGB [r, g, b]
 *     mixed: true treats the whole stack as one stirred layer, for comparison
 *   PS.glaze.layers(stack, cell)             -> [{ pigment, mass, wash }]
 *   PS.glaze.clear(stack)
 *   PS.glaze.MAX
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.spectralKm && PS.render, 'render.js and advanced/spectral_km.js must load before glaze.js');

  const G = (PS.glaze = {});
  const MAX = (G.MAX = 8);
  const BANDS = 31;

  G.create = function (w, h, pigments, paper) {
    const n = w * h;
    return {
      w: w, h: h, pigments: pigments, paper: paper,
      count: new Uint8Array(n),
      pigment: new Uint8Array(n * MAX),
      mass: new Float32Array(n * MAX),
      wash: new Uint16Array(n * MAX),
      paperSpec: PS.spectral.upsample(paper.baseColor.map(PS.color.srgbToLinear))
    };
  };

  G.clear = function (s) { s.count.fill(0); };

  G.add = function (s, cell, pigment, mass, wash) {
    if (mass <= 0) return;
    const base = cell * MAX;
    let top = s.count[cell] - 1;
    if (top >= 0 && s.wash[base + top] === wash && s.pigment[base + top] === pigment) {
      s.mass[base + top] += mass;
      return;
    }
    if (s.count[cell] === MAX) {
      // Full. Merge the two lowest entries, which are the most hidden ones. If
      // they are different pigments the larger one wins; the total is kept.
      const keep = s.mass[base] >= s.mass[base + 1] ? s.pigment[base] : s.pigment[base + 1];
      s.mass[base] += s.mass[base + 1];
      s.pigment[base] = keep;
      for (let k = 1; k < MAX - 1; k++) {
        s.mass[base + k] = s.mass[base + k + 1];
        s.pigment[base + k] = s.pigment[base + k + 1];
        s.wash[base + k] = s.wash[base + k + 1];
      }
      s.count[cell]--;
    }
    top = s.count[cell]++;
    s.pigment[base + top] = pigment;
    s.mass[base + top] = mass;
    s.wash[base + top] = wash;
  };

  // A damp brush loosens the top layer first; what lies below is protected
  // until the layer above it is gone.
  G.lift = function (s, cell, amount) {
    const base = cell * MAX;
    let left = amount;
    while (left > 0 && s.count[cell] > 0) {
      const top = base + s.count[cell] - 1;
      if (s.mass[top] > left) { s.mass[top] -= left; left = 0; }
      else { left -= s.mass[top]; s.mass[top] = 0; s.count[cell]--; }
    }
    return amount - left;
  };

  G.layers = function (s, cell) {
    const out = [];
    for (let k = 0; k < s.count[cell]; k++) {
      const i = cell * MAX + k;
      out.push({ pigment: s.pigment[i], mass: s.mass[i], wash: s.wash[i] });
    }
    return out;
  };

  // One finite Kubelka-Munk layer over a reflectance `below` (see lib/km.js).
  function over(below, k, s) {
    const a = 1 + k / s, b = Math.sqrt(Math.max(a * a - 1, 1e-6));
    const c = b / Math.tanh(b * s);
    return (1 - below * (a - c)) / (a - below + c);
  }

  G.colour = function (s, cell, mixed) {
    const base = cell * MAX, count = s.count[cell], T = PS.spectral.TO_RGB;
    const tex = 0.78 + 0.22 * s.paper.height[cell];
    const out = [0, 0, 0];
    for (let band = 0; band < BANDS; band++) {
      let R = s.paperSpec[band] * tex;
      if (mixed) {
        let K = 0, S = 0;
        for (let k = 0; k < count; k++) {
          const p = s.pigments[s.pigment[base + k]], m = s.mass[base + k] * PS.render.THICKNESS;
          K += m * p.K[band]; S += m * p.S[band];
        }
        if (S > 1e-9) R = over(R, K, S);
      } else {
        // Bottom to top: each layer sees the result so far as its "paper".
        for (let k = 0; k < count; k++) {
          const p = s.pigments[s.pigment[base + k]], m = s.mass[base + k] * PS.render.THICKNESS;
          if (m > 1e-9) R = over(R, m * p.K[band], m * p.S[band]);
        }
      }
      out[0] += T[0][band] * R; out[1] += T[1][band] * R; out[2] += T[2][band] * R;
    }
    return out;
  };

})();
