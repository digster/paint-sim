/* =============================================================================
 * lib/km.js — per-RGB-channel Kubelka-Munk reflectance mixing.
 *
 * Background:
 *   Real paint mixing isn't averaging or even alpha-blending. Pigments are
 *   tiny coloured particles suspended in a binder; each particle absorbs and
 *   scatters incoming light. The result we see is the *reflectance* of a
 *   thick layer of those particles. Kubelka & Munk (1931) showed that for an
 *   "opaque" layer, reflectance is governed by two coefficients per pigment:
 *
 *     K = absorption coefficient
 *     S = scattering coefficient
 *
 *   The KM reflectance for a thick layer is:
 *
 *     R = 1 + K/S - sqrt((K/S)^2 + 2*K/S)
 *
 *   When mixing two pigments, K and S add up *linearly* in proportion to
 *   pigment concentration, then the equation above gives the mixed colour.
 *
 *   This is why paint behaves the way it does: yellow has high K in blue
 *   wavelengths but low S, blue has high K in red, etc., and mixing them
 *   produces a green that no amount of sRGB averaging can approximate.
 *
 * Caveat — this is a per-RGB simplification:
 *   Real K-M is *spectral* — K and S depend on wavelength. With only three
 *   channels (R, G, B) certain mixes that work in real life break down,
 *   most famously yellow + blue, which here gives gray instead of green.
 *   Chapter 04 shows this on purpose; the advanced spectral track ships the
 *   31-band fix.
 *
 * Public surface:
 *   PS.km.reflectance(K, S)
 *      -> per-channel reflectance for a thick layer
 *      K, S: arrays of length 3
 *
 *   PS.km.mix(pigments, weights)
 *      -> mix N pigments by weight
 *      pigments: [{K:[r,g,b], S:[r,g,b]}, ...]
 *      weights:  [w0, w1, ...]   (will be normalised internally)
 *      returns sRGB triple in [0,1]
 *
 *   PS.km.compositeOver(below, above, thickness)
 *      -> composite a finite-thickness pigment layer over a substrate
 *      below: sRGB triple (e.g. paper colour)
 *      above: {K:[r,g,b], S:[r,g,b]}  (the pigment)
 *      thickness: scalar > 0
 *      returns sRGB triple in [0,1]
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.color, 'core.js and color.js must load before km.js');

  const KM = (PS.km = {});

  // tiny epsilon to keep S out of zero (would divide by 0 otherwise).
  const EPS = 1e-6;

  // ---------------------------------------------------------------------------
  // Single-pigment thick-layer reflectance, per channel. Treats R,G,B as if
  // they were three independent wavelength bands (the per-RGB approximation).
  // ---------------------------------------------------------------------------

  function reflectanceChannel(k, s) {
    const ks = k / Math.max(s, EPS);
    // Mathematically: R = 1 + ks - sqrt(ks^2 + 2*ks)
    return 1 + ks - Math.sqrt(ks * ks + 2 * ks);
  }

  KM.reflectance = function (K, S) {
    return [
      reflectanceChannel(K[0], S[0]),
      reflectanceChannel(K[1], S[1]),
      reflectanceChannel(K[2], S[2])
    ];
  };

  // ---------------------------------------------------------------------------
  // Mix N pigments by weight. The K,S of the mixture are weighted means of
  // each pigment's K,S; reflectance is then evaluated from those mixed
  // coefficients.
  //
  // Returned triple is in sRGB. Internally the math is in linear-light: the
  // KM equation gives a *reflectance*, which is a linear quantity. We encode
  // back to sRGB only on the way out.
  // ---------------------------------------------------------------------------

  KM.mix = function (pigments, weights) {
    PS.assert(pigments.length === weights.length, 'mix: pigments/weights length mismatch');
    let wsum = 0;
    for (let i = 0; i < weights.length; i++) wsum += weights[i];
    PS.assert(wsum > 0, 'mix: weights sum to zero');

    let kr = 0, kg = 0, kb = 0;
    let sr = 0, sg = 0, sb = 0;
    for (let i = 0; i < pigments.length; i++) {
      const w = weights[i] / wsum;
      const p = pigments[i];
      kr += w * p.K[0]; kg += w * p.K[1]; kb += w * p.K[2];
      sr += w * p.S[0]; sg += w * p.S[1]; sb += w * p.S[2];
    }
    // R is reflectance in linear-light space.
    const Rr = reflectanceChannel(kr, sr);
    const Rg = reflectanceChannel(kg, sg);
    const Rb = reflectanceChannel(kb, sb);
    return [
      PS.color.linearToSrgb(Rr),
      PS.color.linearToSrgb(Rg),
      PS.color.linearToSrgb(Rb)
    ];
  };

  // ---------------------------------------------------------------------------
  // Finite-thickness composite. Given a substrate (paper) and a pigment
  // layer of thickness `d`, what's the perceived colour?
  //
  // KM gives this in closed form. With a = (K + S) / S and b = sqrt(a^2 - 1):
  //
  //     R(d) = (1 - R_g * (a - b * coth(b*S*d))) / (a - R_g + b * coth(b*S*d))
  //
  // where R_g is the substrate reflectance and coth is the hyperbolic
  // cotangent. This is the "Kubelka-Munk turbid medium" formula; for d -> oo
  // it reduces to the thick-layer reflectance above.
  //
  // We work per-channel in linear light. `below` is taken as already-sRGB
  // (e.g. the paper colour) and is converted to linear here.
  // ---------------------------------------------------------------------------

  KM.compositeOver = function (below, above, thickness) {
    const Rbelow = [
      PS.color.srgbToLinear(below[0]),
      PS.color.srgbToLinear(below[1]),
      PS.color.srgbToLinear(below[2])
    ];
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const k = above.K[c], s = Math.max(above.S[c], EPS);
      const a = (k + s) / s;
      const b = Math.sqrt(Math.max(a * a - 1, EPS));
      // coth(x) = (e^x + e^-x) / (e^x - e^-x)
      const x = b * s * thickness;
      const ex = Math.exp(x);
      const enx = 1 / ex;
      const coth = (ex + enx) / (ex - enx + EPS);
      const denom = a - Rbelow[c] + b * coth;
      const numer = 1 - Rbelow[c] * (a - b * coth);
      // Guard against tiny denominators producing inf — clamp to [0,1].
      const r = denom !== 0 ? numer / denom : Rbelow[c];
      out[c] = PS.color.linearToSrgb(PS.clamp(r, 0, 1));
    }
    return out;
  };

})();
