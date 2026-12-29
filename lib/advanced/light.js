/* =============================================================================
 * lib/advanced/light.js — light sources as spectra, and paint seen under them.
 *
 * A reflectance curve says which share of each wavelength a paint returns. What
 * reaches the eye also depends on which wavelengths were there to begin with.
 * An RGB renderer cannot ask that question; a spectral one gets the answer by
 * multiplying two curves.
 *
 * Public surface:
 *   PS.light.daylight(kelvin)  -> Float32Array(31), CIE D-series, 4000..10000 K
 *   PS.light.lamp(kelvin)      -> Float32Array(31), black body (candle, bulb)
 *   PS.light.white(spd)        -> XYZ of white paper under that light, Y = 1
 *   PS.light.see(reflectance, spd, adapt) -> linear sRGB
 *     adapt: true if the eye has got used to the light (Bradford, see
 *            lib/advanced/tonemap.js), false for what a D65 camera would record
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.spectral && PS.tonemap, 'spectral.js and tonemap.js must load before advanced/light.js');

  const L = (PS.light = {});

  // The CIE describes daylight as an average curve plus two corrections:
  // S1 for more or less blue sky, S2 for haze and water vapour. 400..700 nm.
  const S0 = [94.8, 104.8, 105.9, 96.8, 113.9, 125.6, 125.5, 121.3, 121.3, 113.5, 113.1, 110.8, 106.5, 108.8, 105.3, 104.4,
    100.0, 96.0, 95.1, 89.1, 90.5, 90.3, 88.4, 84.0, 85.1, 81.9, 82.6, 84.9, 81.3, 71.9, 74.3];
  const S1 = [43.4, 46.3, 43.9, 37.1, 36.7, 35.9, 32.6, 27.9, 24.3, 20.1, 16.2, 13.2, 8.6, 6.1, 4.2, 1.9,
    0.0, -1.6, -3.5, -3.5, -5.8, -7.2, -8.6, -9.5, -10.9, -10.7, -12.0, -14.0, -13.6, -12.0, -13.3];
  const S2 = [-1.1, -0.5, -0.7, -1.2, -2.6, -2.9, -2.8, -2.6, -2.6, -1.8, -1.5, -1.3, -1.2, -1.0, -0.5, -0.3,
    0.0, 0.2, 0.5, 2.1, 3.2, 4.1, 4.7, 5.1, 6.7, 7.3, 8.6, 9.8, 10.2, 8.3, 9.6];

  L.daylight = function (kelvin) {
    const T = PS.clamp(kelvin, 4000, 25000);
    // Chromaticity of daylight at this temperature, then the two weights.
    const x = T <= 7000
      ? -4.6070e9 / (T * T * T) + 2.9678e6 / (T * T) + 99.11 / T + 0.244063
      : -2.0064e9 / (T * T * T) + 1.9018e6 / (T * T) + 247.48 / T + 0.237040;
    const y = -3 * x * x + 2.87 * x - 0.275;
    const M = 0.0241 + 0.2562 * x - 0.7341 * y;
    const m1 = (-1.3515 - 1.7703 * x + 5.9114 * y) / M;
    const m2 = (0.0300 - 31.4424 * x + 30.0717 * y) / M;
    return Float32Array.from(S0, function (s, i) { return s + m1 * S1[i] + m2 * S2[i]; });
  };

  // Planck's law, scaled to 100 at 560 nm like the daylight curves.
  L.lamp = function (kelvin) {
    const c2 = 1.4388e7;                                  // nm · K
    const planck = function (nm) { return Math.pow(nm, -5) / (Math.exp(c2 / (nm * kelvin)) - 1); };
    const at560 = planck(560);
    return Float32Array.from(PS.spectral.LAMBDAS, function (nm) { return 100 * planck(nm) / at560; });
  };

  function toXyz(reflectance, spd) {
    const cmf = window.PS_CIE1931;
    let X = 0, Y = 0, Z = 0, white = 0;
    for (let i = 0; i < 31; i++) {
      const e = spd[i] * (reflectance ? reflectance[i] : 1);
      X += e * cmf.x[i]; Y += e * cmf.y[i]; Z += e * cmf.z[i];
      white += spd[i] * cmf.y[i];
    }
    return [X / white, Y / white, Z / white];
  }

  L.white = function (spd) { return toXyz(null, spd); };

  L.see = function (reflectance, spd, adapt) {
    let xyz = toXyz(reflectance, spd);
    if (adapt) xyz = PS.tonemap.apply3(PS.tonemap.adaptation(L.white(spd), 'D65'), xyz);
    return PS.spectral.xyzToLinearSrgb(xyz);
  };

})();
