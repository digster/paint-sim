/* =============================================================================
 * lib/paper.js — procedural paper texture generation.
 *
 * A sheet of watercolor paper is more than a flat surface. The simulation
 * cares about two scalar fields:
 *
 *   height     -- micro-topography, range [0, 1]. Valleys (low height) catch
 *                 pigment when water dries (granulation), and they steer
 *                 lateral flow (water tends downhill).
 *
 *   absorbency -- how much water this cell can soak up before the surface
 *                 puddles, range [0, 1]. Cold-press and rough papers are
 *                 absorbent unevenly, contributing to the natural feathering
 *                 watercolour is famous for.
 *
 * We generate both fields with multi-octave value noise. We also derive the
 * paper's *visible colour* from the height field — slightly warm, brighter
 * on peaks, darker in valleys — for use as a substrate by render.js.
 *
 * Public surface:
 *   PS.paper.generate(w, h, opts)
 *      opts: { type, seed, octaves, baseFreq, amplitude, contrast }
 *      type: 'cold-press' | 'hot-press' | 'rough'
 *      returns: { height: Float32Array, absorbency: Float32Array,
 *                 baseColor: [r,g,b] }
 *
 *   PS.paper.toImageData(paper, w, h, imageData)
 *      Writes a visualisation of the paper into ImageData (used as a
 *      backdrop for chapters that don't yet do composition).
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.grid, 'core.js + grid.js must load before paper.js');

  const PP = (PS.paper = {});

  // ---------------------------------------------------------------------------
  // Value noise. We sample a hash-based pseudo-random value at integer grid
  // points and bilinearly interpolate. Multi-octave summation gives a
  // smoothly fractal field that resembles paper grain.
  //
  // We avoid Perlin/simplex noise to keep this dependency-free; value noise
  // is sufficient and arguably more "papery" because it doesn't have the
  // characteristic Perlin diagonal banding.
  // ---------------------------------------------------------------------------

  function hash(x, y, seed) {
    // Simple integer hash. Mixes coordinates with a seed and folds via
    // multiplications + xors. Good enough for paper noise; not cryptographic.
    let h = (x * 374761393 + y * 668265263 + seed * 982451653) | 0;
    h = (h ^ (h >>> 13)) * 1274126177 | 0;
    h = h ^ (h >>> 16);
    // Map to [0, 1)
    return ((h >>> 0) % 65536) / 65536;
  }

  function smoothNoise(x, y, seed) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    // Smoothstep on the fraction gives C1 continuity, less blocky than raw
    // bilinear.
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = hash(xi,     yi,     seed);
    const b = hash(xi + 1, yi,     seed);
    const c = hash(xi,     yi + 1, seed);
    const d = hash(xi + 1, yi + 1, seed);
    const ab = a + (b - a) * sx;
    const cd = c + (d - c) * sx;
    return ab + (cd - ab) * sy;
  }

  function fbm(x, y, octaves, baseFreq, seed) {
    let amp = 0.5;
    let freq = baseFreq;
    let sum = 0;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * smoothNoise(x * freq, y * freq, seed + i * 13);
      norm += amp;
      amp *= 0.5;
      freq *= 2.0;
    }
    return sum / norm;
  }

  // ---------------------------------------------------------------------------
  // Paper presets. Each tweaks how much grain you see and how absorbent the
  // paper is. The numbers below are tuned by eye, not by spec sheet.
  // ---------------------------------------------------------------------------

  const PRESETS = {
    'hot-press': {                   // smooth paper, hardly any tooth
      octaves: 4, baseFreq: 0.04, amplitude: 0.18, contrast: 1.10,
      absorbBase: 0.55, absorbVar: 0.08
    },
    'cold-press': {                  // medium tooth, classic watercolour paper
      octaves: 5, baseFreq: 0.06, amplitude: 0.42, contrast: 1.25,
      absorbBase: 0.60, absorbVar: 0.18
    },
    'rough': {                       // pronounced tooth, dramatic granulation
      octaves: 6, baseFreq: 0.08, amplitude: 0.60, contrast: 1.40,
      absorbBase: 0.65, absorbVar: 0.30
    }
  };

  // ---------------------------------------------------------------------------
  // generate() — fills both fields and returns them.
  //
  // Performance: each cell calls fbm() once for height and once for
  // absorbency. At 256² with octaves=5 that's ~328k noise evaluations, which
  // takes a few ms — fast enough that we regenerate on demand from sliders.
  // ---------------------------------------------------------------------------

  PP.generate = function (w, h, opts) {
    opts = opts || {};
    const type = opts.type || 'cold-press';
    const preset = PRESETS[type];
    PS.assert(preset, 'unknown paper type: ' + type);
    const seed = (opts.seed != null ? opts.seed : 1) | 0;
    const oct = opts.octaves != null ? opts.octaves : preset.octaves;
    const bf = opts.baseFreq != null ? opts.baseFreq : preset.baseFreq;
    const amp = opts.amplitude != null ? opts.amplitude : preset.amplitude;
    const con = opts.contrast != null ? opts.contrast : preset.contrast;
    const ab = opts.absorbBase != null ? opts.absorbBase : preset.absorbBase;
    const av = opts.absorbVar != null ? opts.absorbVar : preset.absorbVar;

    const height = PS.grid.create(w, h);
    const absorb = PS.grid.create(w, h);
    let i = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        // Two independent noise fields (different seed offsets) so absorbency
        // doesn't correlate 1:1 with height -- real paper has independent
        // structure in fibre orientation vs. surface relief.
        const nH = fbm(x, y, oct, bf, seed);
        const nA = fbm(x, y, oct, bf * 0.7, seed + 7919);
        // Centre on 0.5 then push contrast.
        const ch = 0.5 + (nH - 0.5) * con;
        const hv = 0.5 + (PS.clamp(ch, 0, 1) - 0.5) * 2 * (amp / 0.5);
        height[i] = PS.clamp(0.5 + (hv - 0.5), 0, 1);
        absorb[i] = PS.clamp(ab + (nA - 0.5) * 2 * av, 0, 1);
      }
    }

    // Substrate colour: a warm cream with a tiny height-modulated tint, so
    // the paper looks slightly mottled even before any pigment is applied.
    const baseColor = [0.97, 0.95, 0.90];

    return { height: height, absorbency: absorb, baseColor: baseColor };
  };

  // ---------------------------------------------------------------------------
  // toImageData — visualise the paper alone. Useful in chapter 05 before any
  // pigment is on the page.
  // ---------------------------------------------------------------------------

  PP.toImageData = function (paper, w, h, imageData) {
    const data = imageData.data;
    const baseR = paper.baseColor[0] * 255;
    const baseG = paper.baseColor[1] * 255;
    const baseB = paper.baseColor[2] * 255;
    let i = 0, p = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++, p += 4) {
        // Modulate brightness by height (dark valleys, light peaks). This is
        // what the eye reads as "paper texture".
        const k = 0.78 + 0.22 * paper.height[i];
        data[p] = Math.min(255, Math.max(0, baseR * k));
        data[p + 1] = Math.min(255, Math.max(0, baseG * k));
        data[p + 2] = Math.min(255, Math.max(0, baseB * k));
        data[p + 3] = 255;
      }
    }
  };

})();
