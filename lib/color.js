/* =============================================================================
 * lib/color.js — colour-space conversions used throughout the lib.
 *
 * Why this module matters: most "wrong" digital paint mixing happens because
 * code blends sRGB values directly. sRGB is a perceptual encoding, not a
 * linear-light space — averaging two sRGB triples gives a result that is
 * darker than what light physics says it should be. To do *anything* honest
 * with colour (KM mixing, alpha compositing, even bilinear sampling) we
 * convert to linear-light first, do the math, then convert back.
 *
 * Public surface:
 *   PS.color.srgbToLinear(c)    // c in [0,1]    -> linear in [0,1]
 *   PS.color.linearToSrgb(l)    // l in [0,1]    -> srgb in [0,1]
 *   PS.color.hexToRgb('#aabbcc') -> [r, g, b] in [0,1] (sRGB)
 *   PS.color.rgbToHex([r,g,b])
 *   PS.color.hsvToRgb([h,s,v])  -> [r,g,b] in [0,1] (sRGB)
 *   PS.color.mixSrgb(a, b, t)   // naive sRGB mix (intentionally wrong, used in chapter 02 to demonstrate)
 *   PS.color.mixLinear(a, b, t) // physically-correct mix of LIGHT, in linear space
 *   PS.color.mixMultiply(a, b, t) // ideal-filter mix: what is left after both colours absorb
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before color.js');

  const C = (PS.color = {});

  // ---------------------------------------------------------------------------
  // sRGB <-> linear. The IEC 61966-2-1 standard piecewise function. For the
  // small linear segment near zero we use the linear approximation; otherwise
  // the gamma-2.4 curve.
  //
  // Many online tutorials simplify with `pow(c, 2.2)` — that's close but
  // visibly wrong in the deep shadows (and breaks blue mixes). We use the
  // exact piecewise form.
  // ---------------------------------------------------------------------------

  C.srgbToLinear = function (c) {
    return c <= 0.04045
      ? c / 12.92
      : Math.pow((c + 0.055) / 1.055, 2.4);
  };

  C.linearToSrgb = function (l) {
    return l <= 0.0031308
      ? 12.92 * l
      : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
  };

  // ---------------------------------------------------------------------------
  // Hex parsing — accepts '#rgb', '#rrggbb', and the same without the leading
  // '#'. Returns sRGB triples in [0,1]. Throws on malformed input because
  // silently returning black hides bugs in chapter pages.
  // ---------------------------------------------------------------------------

  C.hexToRgb = function (hex) {
    let s = hex.charAt(0) === '#' ? hex.slice(1) : hex;
    if (s.length === 3) {
      // '#abc' -> '#aabbcc'
      s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    }
    PS.assert(s.length === 6, 'invalid hex colour: ' + hex);
    const n = parseInt(s, 16);
    return [
      ((n >> 16) & 0xff) / 255,
      ((n >> 8) & 0xff) / 255,
      (n & 0xff) / 255
    ];
  };

  C.rgbToHex = function (rgb) {
    const r = Math.round(PS.clamp(rgb[0], 0, 1) * 255);
    const g = Math.round(PS.clamp(rgb[1], 0, 1) * 255);
    const b = Math.round(PS.clamp(rgb[2], 0, 1) * 255);
    return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
  };

  // ---------------------------------------------------------------------------
  // HSV -> sRGB. Useful for procedural palettes and the colour picker we use
  // for the spectrum slider in advanced/02.
  // ---------------------------------------------------------------------------

  C.hsvToRgb = function (hsv) {
    const h = ((hsv[0] % 1) + 1) % 1;     // wrap into [0,1)
    const s = PS.clamp(hsv[1], 0, 1);
    const v = PS.clamp(hsv[2], 0, 1);
    const i = Math.floor(h * 6);
    const f = h * 6 - i;
    const p = v * (1 - s);
    const q = v * (1 - f * s);
    const t = v * (1 - (1 - f) * s);
    switch (i % 6) {
      case 0: return [v, t, p];
      case 1: return [q, v, p];
      case 2: return [p, v, t];
      case 3: return [p, q, v];
      case 4: return [t, p, v];
      default: return [v, p, q];
    }
  };

  // ---------------------------------------------------------------------------
  // Mixing — intentionally exposing both the wrong and the right ways so that
  // chapter 02 can demonstrate the difference.
  //
  // mixSrgb: average sRGB encodings directly. WRONG for light mixing, looks
  // muddy, blue+yellow goes grey. We keep it because seeing the failure is
  // the whole point of chapter 02.
  //
  // mixLinear: convert -> mix in linear light -> convert back. PHYSICALLY
  // CORRECT for additive light. (Still not correct for paint mixing — see
  // km.js for that.)
  // ---------------------------------------------------------------------------

  C.mixSrgb = function (a, b, t) {
    return [
      PS.lerp(a[0], b[0], t),
      PS.lerp(a[1], b[1], t),
      PS.lerp(a[2], b[2], t)
    ];
  };

  C.mixLinear = function (a, b, t) {
    const ar = C.srgbToLinear(a[0]), ag = C.srgbToLinear(a[1]), ab = C.srgbToLinear(a[2]);
    const br = C.srgbToLinear(b[0]), bg = C.srgbToLinear(b[1]), bb = C.srgbToLinear(b[2]);
    return [
      C.linearToSrgb(PS.lerp(ar, br, t)),
      C.linearToSrgb(PS.lerp(ag, bg, t)),
      C.linearToSrgb(PS.lerp(ab, bb, t))
    ];
  };

  // ---------------------------------------------------------------------------
  // mixMultiply — the simplest subtractive model: treat each colour as a filter.
  //
  // Stacking two filters multiplies what they let through: R = Ra * Rb. For a
  // mix with a share t of colour b, each filter acts at partial strength, which
  // means a power rather than a factor (Beer-Lambert law):
  //
  //     R = Ra^(1-t) * Rb^t
  //
  // Beware of a tempting shortcut: "convert to CMY, average, convert back".
  // CMY is 1 - RGB, so that computes 1 - avg(1-a, 1-b), which is just avg(a, b)
  // again. It looks subtractive and is exactly the additive average.
  // ---------------------------------------------------------------------------

  // No real surface reflects exactly nothing. Without a floor, a single zero
  // would wipe out its channel at any mixing ratio.
  const FLOOR = 0.003;

  C.mixMultiply = function (a, b, t) {
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const ra = Math.max(C.srgbToLinear(a[c]), FLOOR);
      const rb = Math.max(C.srgbToLinear(b[c]), FLOOR);
      out[c] = C.linearToSrgb(Math.pow(ra, 1 - t) * Math.pow(rb, t));
    }
    return out;
  };

})();
