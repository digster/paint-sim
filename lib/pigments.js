/* =============================================================================
 * lib/pigments.js — pigment palette as per-RGB Kubelka-Munk coefficients.
 *
 * Each entry is approximate K, S per RGB channel for a real artist-grade
 * pigment. These are NOT spectrally accurate (the real spectral data lives
 * in assets/spectral_pigments.json.js for the advanced track). Instead these
 * are pedagogically tuned: each pigment's K,S triple was hand-picked so that
 * - the single-pigment reflectance approximates the swatch colour, and
 * - common two-pigment mixes look "right enough" within the per-RGB model.
 *
 * Conventions:
 *   K = absorption (higher = darker, more saturated absorption in that channel)
 *   S = scattering (higher = more opaque / chalkier; lower = more transparent / staining)
 *   density: relative pigment density, used by deposition / settling code
 *   granulation: 0..1 — how strongly this pigment settles into paper valleys
 *
 * Public surface:
 *   PS.pigments.LIST           // ordered array of pigments
 *   PS.pigments.byName(name)   // lookup helper
 *   PS.pigments.swatch(p)      // convenience: returns the pure-pigment sRGB colour
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.km, 'core.js, color.js, km.js must load before pigments.js');

  const P = (PS.pigments = {});

  // ---------------------------------------------------------------------------
  // Palette. Order is intentional — first three are a CMY-ish primary triad
  // because chapter 02 / 03 demos use those by index.
  // ---------------------------------------------------------------------------

  P.LIST = [
    {
      name: 'Hansa Yellow',                    // bright transparent yellow
      K: [0.05, 0.18, 1.85],
      S: [0.95, 0.65, 0.05],
      density: 1.0,
      granulation: 0.05
    },
    {
      name: 'Quinacridone Magenta',            // strong staining magenta
      K: [0.10, 1.45, 0.40],
      S: [0.85, 0.05, 0.55],
      density: 1.05,
      granulation: 0.0
    },
    {
      name: 'Phthalo Blue',                    // intense staining blue-green
      K: [1.55, 0.85, 0.10],
      S: [0.05, 0.30, 0.85],
      density: 1.1,
      granulation: 0.0
    },
    {
      name: 'Ultramarine Blue',                // warmer, more granulating blue
      K: [1.70, 1.00, 0.05],
      S: [0.20, 0.30, 0.65],
      density: 1.4,
      granulation: 0.7
    },
    {
      name: 'Burnt Sienna',                    // warm earth, granulating
      K: [0.18, 0.95, 1.45],
      S: [0.55, 0.30, 0.10],
      density: 1.5,
      granulation: 0.55
    },
    {
      name: 'Viridian',                        // cool granulating green
      K: [1.40, 0.10, 0.95],
      S: [0.15, 0.85, 0.30],
      density: 1.45,
      granulation: 0.6
    },
    {
      name: 'Payne\u2019s Grey',               // a deep neutral, useful for "ink" demos
      K: [1.60, 1.55, 1.30],
      S: [0.45, 0.45, 0.50],
      density: 1.2,
      granulation: 0.25
    },
    {
      name: 'Titanium White',                  // opaque scatterer; high S, low K
      K: [0.02, 0.02, 0.03],
      S: [3.20, 3.20, 3.10],
      density: 1.6,
      granulation: 0.1
    }
  ];

  // ---------------------------------------------------------------------------
  // Helpers.
  // ---------------------------------------------------------------------------

  P.byName = function (name) {
    for (let i = 0; i < P.LIST.length; i++) {
      if (P.LIST[i].name === name) return P.LIST[i];
    }
    return null;
  };

  // Swatch colour of a thick layer of pure pigment (no substrate).
  P.swatch = function (p) {
    return PS.km.mix([p], [1.0]);
  };

})();
