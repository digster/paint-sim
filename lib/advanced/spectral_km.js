/* =============================================================================
 * lib/advanced/spectral_km.js — full 31-band Kubelka-Munk.
 *
 * The same K-M math as lib/km.js, but the K and S are 31-element arrays
 * (one per wavelength bin). Mixing pigments adds K and S point-wise, then
 * we evaluate reflectance per band, then convert to sRGB through the
 * spectral pipeline.
 *
 * Public surface:
 *   PS.spectralKm.LIST                    // pigments from spectral_pigments.json.js, indexable
 *   PS.spectralKm.byName(name)            // lookup helper
 *   PS.spectralKm.thickReflectance(K, S)  // -> Float32Array(31)
 *   PS.spectralKm.compositeOver(belowSpec, K, S, thickness) -> Float32Array(31)
 *   PS.spectralKm.mix(pigments, weights)  // mix N pigments by weight, return sRGB
 *   PS.spectralKm.toSrgb(spectrum)        // proxy to PS.spectral.toSrgb
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.spectral, 'spectral.js must load before spectral_km.js');
  PS.assert(window.PS_PIGMENT_SPECTRAL, 'spectral_pigments.json.js must load before spectral_km.js');

  const SK = (PS.spectralKm = {});
  const EPS = 1e-6;
  const PIG_DATA = window.PS_PIGMENT_SPECTRAL.pigments;

  // Materialise pigments with typed-array K, S so the math stays cheap.
  SK.LIST = PIG_DATA.map(function (p) {
    return {
      name: p.name,
      K: new Float32Array(p.K),
      S: new Float32Array(p.S)
    };
  });

  SK.byName = function (name) {
    for (let i = 0; i < SK.LIST.length; i++) {
      if (SK.LIST[i].name === name) return SK.LIST[i];
    }
    return null;
  };

  // ---------------------------------------------------------------------------
  // Thick-layer reflectance per band. Same closed form as the per-RGB
  // version but evaluated 31 times.
  // ---------------------------------------------------------------------------

  SK.thickReflectance = function (K, S) {
    const out = new Float32Array(31);
    for (let i = 0; i < 31; i++) {
      const ks = K[i] / Math.max(S[i], EPS);
      out[i] = 1 + ks - Math.sqrt(ks * ks + 2 * ks);
    }
    return out;
  };

  // ---------------------------------------------------------------------------
  // Finite-thickness composite over a spectral substrate. Substrate is a
  // 31-band reflectance (Float32Array of length 31).
  // ---------------------------------------------------------------------------

  SK.compositeOver = function (belowSpec, K, S, thickness) {
    const out = new Float32Array(31);
    for (let i = 0; i < 31; i++) {
      const k = K[i], s = Math.max(S[i], EPS);
      const a = (k + s) / s;
      const b = Math.sqrt(Math.max(a * a - 1, EPS));
      const x = b * s * thickness;
      const ex = Math.exp(x);
      const enx = 1 / ex;
      const coth = (ex + enx) / (ex - enx + EPS);
      const denom = a - belowSpec[i] + b * coth;
      const numer = 1 - belowSpec[i] * (a - b * coth);
      const r = denom !== 0 ? numer / denom : belowSpec[i];
      out[i] = PS.clamp(r, 0, 1);
    }
    return out;
  };

  // ---------------------------------------------------------------------------
  // Mix N pigments by weight, return the sRGB result. This is the function
  // the spectral-K-M demo calls per pixel.
  // ---------------------------------------------------------------------------

  SK.mix = function (pigments, weights) {
    let wsum = 0;
    for (let i = 0; i < weights.length; i++) wsum += weights[i];
    PS.assert(wsum > 0, 'spectralKm.mix: weights sum to zero');
    const Kmix = new Float32Array(31);
    const Smix = new Float32Array(31);
    for (let p = 0; p < pigments.length; p++) {
      const w = weights[p] / wsum;
      const Kp = pigments[p].K;
      const Sp = pigments[p].S;
      for (let i = 0; i < 31; i++) {
        Kmix[i] += w * Kp[i];
        Smix[i] += w * Sp[i];
      }
    }
    const reflect = SK.thickReflectance(Kmix, Smix);
    return PS.spectral.toSrgb(reflect);
  };

  SK.toSrgb = function (spectrum) {
    return PS.spectral.toSrgb(spectrum);
  };

})();
