/* =============================================================================
 * lib/advanced/tonemap.js — exposure, tone curves and white-point adaptation.
 *
 * Tone curves were designed for photographs of the real world, where the sun is
 * thousands of times brighter than a shadow. A painting is different: it is a
 * REFLECTANCE, already between 0 and 1, and the brightest thing in it is white
 * paper. Feed that to plain Reinhard, x / (1 + x), and white paper turns into
 * middle grey, because the curve is saving room for highlights that never come.
 *
 * So every curve here is normalised: white paper always maps to display white.
 * `exposure` then decides how strongly the curve bends: close to 0 it is almost
 * a straight line, and higher values open up the darks and compress the lights.
 *
 * Public surface:
 *   PS.tonemap.curve(mode, exposure) -> f(v), with f(0) = 0 and f(1) = 1
 *     mode: 'linear' | 'reinhard' | 'aces'
 *   PS.tonemap.WHITES                -> XYZ of the A, D50 and D65 white points
 *   PS.tonemap.adaptation(from, to)  -> 3x3 matrix, Bradford chromatic adaptation
 *     from, to: a name from WHITES or an XYZ triple
 *   PS.tonemap.apply3(M, v)          -> M · v
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before advanced/tonemap.js');

  const T = (PS.tonemap = {});

  function reinhard(v) { return v / (1 + v); }
  // Krzysztof Narkowicz's fit of the ACES film curve.
  function aces(v) { return (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14); }

  T.curve = function (mode, exposure) {
    const e = exposure == null ? 1 : Math.max(1e-3, exposure);
    if (mode === 'linear') return function (v) { return PS.clamp(v, 0, 1); };
    const f = mode === 'aces' ? aces : reinhard;
    const white = f(e);
    return function (v) { return PS.clamp(f(Math.max(0, v) * e) / white, 0, 1); };
  };

  // ---------------------------------------------------------------------------
  // White-point adaptation. Under a warm lamp white paper is physically orange,
  // yet we see it as white. Bradford models that: go to a cone-like space, scale
  // each channel so the old white lands on the new white, come back.
  // ---------------------------------------------------------------------------

  T.WHITES = {
    A:   [1.09850, 1.0, 0.35585],        // incandescent bulb, 2856 K
    D50: [0.96422, 1.0, 0.82521],        // warm daylight, common in print and galleries
    D65: [0.95047, 1.0, 1.08883]         // average daylight, sRGB white
  };

  const B = [[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]];
  const B_INV = [[0.9869929, -0.1470543, 0.1599627], [0.4323053, 0.5183603, 0.0492912], [-0.0085287, 0.0400428, 0.9684867]];

  T.apply3 = function (M, v) {
    return M.map(function (r) { return r[0] * v[0] + r[1] * v[1] + r[2] * v[2]; });
  };

  T.adaptation = function (from, to) {
    const a = T.apply3(B, T.WHITES[from] || from), b = T.apply3(B, T.WHITES[to] || to);
    // M = B⁻¹ · diag(b / a) · B
    return B_INV.map(function (row) {
      return [0, 1, 2].map(function (j) {
        return row[0] * (b[0] / a[0]) * B[0][j] + row[1] * (b[1] / a[1]) * B[1][j] + row[2] * (b[2] / a[2]) * B[2][j];
      });
    });
  };

})();
