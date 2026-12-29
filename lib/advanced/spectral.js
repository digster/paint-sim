/* =============================================================================
 * lib/advanced/spectral.js — sRGB ↔ 31-band spectral ↔ CIE 1931 ↔ sRGB.
 *
 * The pipeline this module builds:
 *
 *   sRGB color
 *     |  (decode + linearise)
 *     v
 *   linear-light RGB
 *     |  spectralUpsample()
 *     v
 *   31-band reflectance (400..700 nm at 10 nm steps)
 *     |  pigment math (in spectral_km.js)
 *     v
 *   31-band reflectance
 *     |  spectrumToXYZ() · D65 illuminant · CIE 1931 observer
 *     v
 *   CIE XYZ
 *     |  xyzToLinearSrgb() · sRGB encode
 *     v
 *   sRGB color
 *
 * Spectral upsampling follows Jakob & Hanika (2019): every reflectance is a
 * smooth function with only three coefficients, a parabola squeezed into
 * [0, 1] by a sigmoid,
 *
 *     R(λ) = S(c0·x² + c1·x + c2),   S(p) = 1/2 + p / (2·√(1 + p²))
 *
 * where x is the wavelength mapped to [-1, 1]. Three unknowns and three
 * targets (r, g, b), so we can solve for the curve that has exactly the colour
 * we asked for. The paper bakes the answers into a table; we run the solver
 * directly, because we only ever need a handful of colours.
 *
 * Public surface:
 *   PS.spectral.LAMBDAS           // [400, 410, ..., 700], length 31
 *   PS.spectral.D65                // [31] illuminant samples (normalised)
 *   PS.spectral.upsample(linRGB)   // -> Float32Array(31)
 *   PS.spectral.toXYZ(spectrum)    // -> [X, Y, Z]
 *   PS.spectral.xyzToLinearSrgb([X,Y,Z]) -> [r,g,b]
 *   PS.spectral.toLinearSrgb(spectrum) // -> [r,g,b], unclamped
 *   PS.spectral.TO_RGB            // 3 rows of 31 weights: spectrum -> linear sRGB in one step
 *   PS.spectral.toSrgb(spectrum)   // convenience: full pipeline -> sRGB
 *
 * Inputs/outputs in linear-light RGB unless explicitly named "srgb".
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.color, 'core.js + color.js must load before advanced/spectral.js');
  PS.assert(window.PS_CIE1931, 'cie1931_cmf.json.js must load before advanced/spectral.js');

  PS.spectral = PS.spectral || {};
  const SP = PS.spectral;

  SP.LAMBDAS = window.PS_CIE1931.lambda;
  PS.assert(SP.LAMBDAS.length === 31, 'expected 31-band CIE data');

  // ---------------------------------------------------------------------------
  // D65 illuminant: daylight, and the white of an sRGB display.
  // ---------------------------------------------------------------------------

  // Approximate D65 spectral power distribution at 10 nm steps from 400-700.
  // Values from CIE 15 (2004), normalised to D65[560] ≈ 100.
  const D65_RAW = [82.75,91.49,93.43,86.68,104.86,117.01,117.81,114.86,115.92,108.81,109.35,107.80,104.79,107.69,104.41,104.05,100.00,96.33,95.79,88.69,90.01,89.60,87.70,83.29,83.70,80.03,80.21,82.28,78.28,69.72,71.61];
  // Only ratios matter: toXYZ() divides the overall brightness out again.
  let dmax = 0;
  for (let i = 0; i < D65_RAW.length; i++) if (D65_RAW[i] > dmax) dmax = D65_RAW[i];
  SP.D65 = new Float32Array(31);
  for (let i = 0; i < 31; i++) SP.D65[i] = D65_RAW[i] / dmax;

  // ---------------------------------------------------------------------------
  // Spectrum -> XYZ. Standard CIE integration with a D65 illuminant. We
  // multiply by the wavelength step (10 nm) and the D65 illuminant, then
  // sum against each colour-matching function.
  //
  // The result is in arbitrary units; we divide by the integral of D65
  // against ȳ so that a perfectly white reflectance (all 1) integrates
  // to Y = 1.
  // ---------------------------------------------------------------------------

  // Pre-compute D65 normaliser (same idea: a perfect-white reflector should
  // integrate to (1, 1, 1) after the divide).
  const cmf = window.PS_CIE1931;
  const D65_ymax = (function () {
    let s = 0;
    for (let i = 0; i < 31; i++) s += cmf.y[i] * SP.D65[i];
    return s;
  })();

  SP.toXYZ = function (spectrum) {
    let X = 0, Y = 0, Z = 0;
    for (let i = 0; i < 31; i++) {
      const e = spectrum[i] * SP.D65[i];
      X += e * cmf.x[i];
      Y += e * cmf.y[i];
      Z += e * cmf.z[i];
    }
    return [X / D65_ymax, Y / D65_ymax, Z / D65_ymax];
  };

  // ---------------------------------------------------------------------------
  // XYZ -> linear sRGB. Standard sRGB matrix (D65 white point). Followed
  // by sRGB encode if you want display-ready values.
  // ---------------------------------------------------------------------------

  SP.xyzToLinearSrgb = function (xyz) {
    const X = xyz[0], Y = xyz[1], Z = xyz[2];
    return [
      3.2406 * X + -1.5372 * Y + -0.4986 * Z,
      -0.9689 * X +  1.8758 * Y +  0.0415 * Z,
       0.0557 * X + -0.2040 * Y +  1.0570 * Z
    ];
  };

  // ---------------------------------------------------------------------------
  // Everything from spectrum to linear sRGB is a sum of products, so the
  // illuminant, the matching functions and the matrix collapse into one table
  // of 3 x 31 weights. The renderers use it to skip the XYZ detour.
  // ---------------------------------------------------------------------------

  SP.TO_RGB = [new Float32Array(31), new Float32Array(31), new Float32Array(31)];
  (function () {
    const one = new Float32Array(31);
    for (let i = 0; i < 31; i++) {
      one.fill(0); one[i] = 1;
      const rgb = SP.xyzToLinearSrgb(SP.toXYZ(one));
      for (let c = 0; c < 3; c++) SP.TO_RGB[c][i] = rgb[c];
    }
  })();

  SP.toLinearSrgb = function (spectrum) {
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const w = SP.TO_RGB[c];
      let sum = 0;
      for (let i = 0; i < 31; i++) sum += w[i] * spectrum[i];
      out[c] = sum;
    }
    return out;
  };

  SP.toSrgb = function (spectrum) {
    return SP.toLinearSrgb(spectrum).map(function (v) {
      return PS.color.linearToSrgb(PS.clamp(v, 0, 1));
    });
  };

  // ---------------------------------------------------------------------------
  // Upsampling: linear RGB -> 31-band reflectance (Jakob & Hanika 2019).
  //
  // Newton's method on three unknowns: evaluate the curve, see how far its
  // colour is from the target, follow the 3x3 matrix of derivatives to a better
  // guess. Two things keep it on track:
  //
  //   - Levenberg-Marquardt damping. If a step makes things worse, take a
  //     shorter one; if it helps, get bolder.
  //   - Walking there from grey. For a grey the answer is known (flat curve).
  //     Vivid colours are approached in small stages, each starting from the
  //     previous solution, so the solver never has to jump far.
  // ---------------------------------------------------------------------------

  const X = SP.LAMBDAS.map(function (l) { return (l - 550) / 150; });

  function curve(c, out) {
    for (let i = 0; i < 31; i++) {
      const p = (c[0] * X[i] + c[1]) * X[i] + c[2];
      out[i] = 0.5 + p / (2 * Math.sqrt(1 + p * p));
    }
    return out;
  }

  function distance(spec, target) {
    const rgb = SP.toLinearSrgb(spec);
    return Math.hypot(rgb[0] - target[0], rgb[1] - target[1], rgb[2] - target[2]);
  }

  // Solve the 3x3 system A·x = y by Cramer's rule.
  function solve3(A, y) {
    const det = function (a, b, c) {
      return a[0] * (b[1] * c[2] - b[2] * c[1])
           - b[0] * (a[1] * c[2] - a[2] * c[1])
           + c[0] * (a[1] * b[2] - a[2] * b[1]);
    };
    const col = function (j) { return [A[0][j], A[1][j], A[2][j]]; };
    const a = col(0), b = col(1), c = col(2), d = det(a, b, c);
    if (Math.abs(d) < 1e-300) return null;
    return [det(y, b, c) / d, det(a, y, c) / d, det(a, b, y) / d];
  }

  function refine(c, target, spec) {
    let damping = 1e-3;
    let err = distance(curve(c, spec), target);
    for (let iter = 0; iter < 40 && err > 1e-5; iter++) {
      // J[row][j]: how colour channel `row` responds to coefficient `j`.
      const rgb = SP.toLinearSrgb(spec);
      const J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let i = 0; i < 31; i++) {
        const p = (c[0] * X[i] + c[1]) * X[i] + c[2];
        const slope = 0.5 * Math.pow(1 + p * p, -1.5);
        for (let row = 0; row < 3; row++) {
          const w = SP.TO_RGB[row][i] * slope;
          J[row][0] += w * X[i] * X[i]; J[row][1] += w * X[i]; J[row][2] += w;
        }
      }
      // Damped normal equations: (JᵀJ + damping·diag) step = Jᵀ·miss
      const N = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], y = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        for (let row = 0; row < 3; row++) {
          y[a] += J[row][a] * (target[row] - rgb[row]);
          for (let b = 0; b < 3; b++) N[a][b] += J[row][a] * J[row][b];
        }
      }
      for (let a = 0; a < 3; a++) N[a][a] *= 1 + damping;
      const step = solve3(N, y);
      if (!step) break;
      const next = [c[0] + step[0], c[1] + step[1], c[2] + step[2]];
      const nextErr = distance(curve(next, spec), target);
      if (nextErr < err) {
        c = next; err = nextErr; damping = Math.max(1e-12, damping * 0.2);
      } else {
        curve(c, spec);                              // undo the failed attempt
        damping *= 8;
        if (damping > 1e8) break;
      }
    }
    return c;
  }

  SP.upsample = function (linRGB) {
    // The sigmoid only reaches 0 and 1 at infinity, so aim just inside.
    const target = [0, 1, 2].map(function (i) { return PS.clamp(linRGB[i], 0.0005, 0.9985); });
    const grey = PS.clamp(0.2126 * target[0] + 0.7152 * target[1] + 0.0722 * target[2], 0.02, 0.98);
    const spec = new Float32Array(31);
    // Inverse of the sigmoid gives the flat curve for that grey.
    let c = [0, 0, (2 * grey - 1) / (2 * Math.sqrt(grey * (1 - grey)))];
    const spread = Math.max.apply(null, target) - Math.min.apply(null, target);
    const stages = Math.max(1, Math.ceil(spread * 12));
    for (let k = 1; k <= stages; k++) {
      const t = k / stages;
      c = refine(c, target.map(function (v) { return grey + (v - grey) * t; }), spec);
    }
    return curve(c, spec);
  };

  // ---------------------------------------------------------------------------
  // Round trip for chapter 02's demo: srgb -> spectrum -> srgb. Any difference
  // from the input is the upsampling error.
  // ---------------------------------------------------------------------------

  SP.roundTripSrgb = function (srgb) {
    return SP.toSrgb(SP.upsample(srgb.map(PS.color.srgbToLinear)));
  };

})();
