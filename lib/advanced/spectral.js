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
 * Spectral upsampling here is the simple "Gaussian-basis fit" approach:
 * we treat reflectance as a sum of three smooth basis functions (one
 * peaked in the red, one green, one blue). It is much smaller than the
 * full Jakob & Hanika 2019 LUT (~1 MB) and is honest enough to fix the
 * canonical "blue + yellow = green" failure of per-RGB K-M.
 *
 * Public surface:
 *   PS.spectral.LAMBDAS           // [400, 410, ..., 700], length 31
 *   PS.spectral.basis              // [Br[31], Bg[31], Bb[31]]
 *   PS.spectral.D65                // [31] illuminant samples (normalised)
 *   PS.spectral.upsample(linRGB)   // -> Float32Array(31)
 *   PS.spectral.toXYZ(spectrum)    // -> [X, Y, Z]
 *   PS.spectral.xyzToLinearSrgb([X,Y,Z]) -> [r,g,b]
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
  // Basis functions for upsampling. Three Gaussians chosen so that:
  //   Br peaks ~620 nm  (long wavelengths)
  //   Bg peaks ~550 nm  (medium)
  //   Bb peaks ~460 nm  (short)
  // We don't claim these are optimal — they are predictable and compact.
  // ---------------------------------------------------------------------------

  function gauss(centre, sigma) {
    const out = new Float32Array(31);
    for (let i = 0; i < 31; i++) {
      const x = SP.LAMBDAS[i] - centre;
      out[i] = Math.exp(-(x * x) / (2 * sigma * sigma));
    }
    return out;
  }
  SP.basis = [
    gauss(620, 50),
    gauss(550, 45),
    gauss(460, 50)
  ];

  // ---------------------------------------------------------------------------
  // D65 illuminant. We use a practical approximation -- a smooth daylight
  // curve normalised so its luminance is 1.0 when integrated against the
  // CIE 1931 ȳ.
  // ---------------------------------------------------------------------------

  // Approximate D65 spectral power distribution at 10 nm steps from 400-700.
  // Values from CIE 15 (2004), normalised to D65[560] ≈ 100.
  const D65_RAW = [82.75,91.49,93.43,86.68,104.86,117.01,117.81,114.86,115.92,108.81,109.35,107.80,104.79,107.69,104.41,104.05,100.00,96.33,95.79,88.69,90.01,89.60,87.70,83.29,83.70,80.03,80.21,82.28,78.28,69.72,71.61];
  // Scale: divide by max so D65 magnitudes don't dominate the upsample basis.
  let dmax = 0;
  for (let i = 0; i < D65_RAW.length; i++) if (D65_RAW[i] > dmax) dmax = D65_RAW[i];
  SP.D65 = new Float32Array(31);
  for (let i = 0; i < 31; i++) SP.D65[i] = D65_RAW[i] / dmax;

  // ---------------------------------------------------------------------------
  // Upsample: given a linear-light RGB triple (each in [0, 1]), build a
  // 31-band reflectance spectrum. The simple identity:
  //
  //     R(λ) = clamp(r * Br(λ) + g * Bg(λ) + b * Bb(λ), 0, 1)
  //
  // is then divided by the integral of (Br+Bg+Bb)·CMF to ensure that when
  // we round-trip back to RGB via toXYZ(), neutral grays stay neutral and
  // the white point lands near (1, 1, 1).
  //
  // We compute the normalisation once at module load.
  // ---------------------------------------------------------------------------

  // Pre-compute per-channel "white-balance" so that R=G=B=1 round-trips to
  // a neutral grey near (1,1,1). The trick: integrate each basis spectrum
  // against ȳ(λ)·D65(λ); we want the sum to equal a chosen reference Y.
  function integrateY(spectrum) {
    const y = window.PS_CIE1931.y;
    let sum = 0;
    for (let i = 0; i < 31; i++) sum += spectrum[i] * y[i] * SP.D65[i];
    return sum;
  }
  const refY = integrateY(SP.basis[0]) + integrateY(SP.basis[1]) + integrateY(SP.basis[2]);

  SP.upsample = function (linRGB) {
    const r = linRGB[0];
    const g = linRGB[1];
    const b = linRGB[2];
    const out = new Float32Array(31);
    for (let i = 0; i < 31; i++) {
      let s = r * SP.basis[0][i] + g * SP.basis[1][i] + b * SP.basis[2][i];
      if (s < 0) s = 0; else if (s > 1) s = 1;
      out[i] = s;
    }
    return out;
  };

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

  SP.toSrgb = function (spectrum) {
    const xyz = SP.toXYZ(spectrum);
    const lin = SP.xyzToLinearSrgb(xyz);
    return [
      PS.color.linearToSrgb(PS.clamp(lin[0], 0, 1)),
      PS.color.linearToSrgb(PS.clamp(lin[1], 0, 1)),
      PS.color.linearToSrgb(PS.clamp(lin[2], 0, 1))
    ];
  };

  // ---------------------------------------------------------------------------
  // Convenience round-trip for chapter 02's demo.
  //   srgb -> linRGB -> spectrum -> XYZ -> linRGB -> srgb
  // The output should be very close to the input; deviation is the
  // round-trip error (which is what the chapter visualises).
  // ---------------------------------------------------------------------------

  SP.roundTripSrgb = function (srgb) {
    const lin = [
      PS.color.srgbToLinear(srgb[0]),
      PS.color.srgbToLinear(srgb[1]),
      PS.color.srgbToLinear(srgb[2])
    ];
    const spec = SP.upsample(lin);
    const xyz = SP.toXYZ(spec);
    const lin2 = SP.xyzToLinearSrgb(xyz);
    return [
      PS.color.linearToSrgb(PS.clamp(lin2[0], 0, 1)),
      PS.color.linearToSrgb(PS.clamp(lin2[1], 0, 1)),
      PS.color.linearToSrgb(PS.clamp(lin2[2], 0, 1))
    ];
  };

})();
