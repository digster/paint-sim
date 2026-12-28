/* =============================================================================
 * tools/build_pigments.js — regenerate both pigment palettes from one source.
 *
 *   node tools/build_pigments.js          rewrite the two data files
 *   node tools/build_pigments.js --print  just show the resulting swatches
 *
 * You only need this if you want to change a pigment. The generated files are
 * committed, so the course itself still has no build step.
 *
 * Each pigment is described the way a spectrophotometer sees it: by the
 * reflectance R(λ) of a thick layer ("masstone"). Kubelka-Munk inverts that to
 *
 *     K(λ) = S(λ) · (1 - R)² / (2R)
 *
 * so the spectral swatch matches the curve by construction. The per-RGB
 * palette is then derived from the spectral one: same inversion, using the
 * swatch's linear RGB as the three "bands". That guarantees both palettes
 * show the same colour for the same pigment, and any difference between a
 * per-RGB mix and a spectral mix comes from the model, not from the data.
 *
 * The curves are smooth approximations of published masstones, not
 * measurements of a particular tube of paint.
 * =========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
globalThis.window = globalThis;
for (const f of ['lib/core.js', 'lib/color.js', 'assets/cie1931_cmf.json.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), { filename: f });
}
const PS = globalThis.PS, CIE = globalThis.PS_CIE1931;
const LAMBDA = CIE.lambda;

const rise = (l, centre, width) => 1 / (1 + Math.exp(-(l - centre) / width));
const bump = (l, centre, width) => Math.exp(-((l - centre) ** 2) / (2 * width * width));

// density: relative settling speed. granulation: 0..1, preference for valleys.
const PIGMENTS = [
  { name: 'Hansa Yellow', S: 0.50, density: 1.0, granulation: 0.05,
    note: 'Absorbs violet and blue, reflects everything above ~500 nm.',
    R: (l) => 0.03 + 0.85 * rise(l, 502, 9) },
  { name: 'Quinacridone Magenta', S: 0.40, density: 1.05, granulation: 0.0,
    note: 'Absorbs green, passes red strongly and violet-blue weakly.',
    R: (l) => 0.04 + 0.72 * rise(l, 612, 11) + 0.30 * bump(l, 435, 32) },
  { name: 'Phthalo Blue', S: 0.40, density: 1.1, granulation: 0.0,
    note: 'Leans green: still reflects a little at 500-530 nm, absorbs all red.',
    R: (l) => 0.02 + 0.50 * bump(l, 468, 34) },
  { name: 'Ultramarine Blue', S: 0.40, density: 1.4, granulation: 0.7,
    note: 'Leans violet: absorbs green, and reflects again past 680 nm.',
    R: (l) => 0.025 + 0.50 * bump(l, 444, 32) + 0.30 * rise(l, 690, 10) },
  { name: 'Burnt Sienna', S: 0.45, density: 1.5, granulation: 0.55,
    note: 'A dull orange: a slow rise toward the red end.',
    R: (l) => 0.04 + 0.36 * rise(l, 592, 16) },
  { name: 'Viridian', S: 0.40, density: 1.45, granulation: 0.6,
    note: 'One green hump; absorbs violet and red.',
    R: (l) => 0.03 + 0.36 * bump(l, 508, 30) },
  { name: 'Payne\u2019s Grey', S: 0.45, density: 1.2, granulation: 0.25,
    note: 'Dark and nearly flat, with a slight blue bias.',
    R: (l) => 0.055 + 0.045 * bump(l, 455, 55) },
  { name: 'Titanium White', S: 3.20, density: 1.6, granulation: 0.1,
    note: 'Hardly absorbs, scatters strongly: opaque.',
    R: (l) => 0.95 - 0.35 * (1 - rise(l, 405, 5)) }
];

const invert = (R, S) => S * (1 - R) ** 2 / (2 * R);

// Same illuminant table and matrix as lib/advanced/spectral.js.
const D65 = [82.75,91.49,93.43,86.68,104.86,117.01,117.81,114.86,115.92,108.81,109.35,107.80,104.79,107.69,104.41,104.05,100.00,96.33,95.79,88.69,90.01,89.60,87.70,83.29,83.70,80.03,80.21,82.28,78.28,69.72,71.61];
function linearRgb(R) {
  let X = 0, Y = 0, Z = 0, n = 0;
  for (let i = 0; i < 31; i++) {
    X += R[i] * D65[i] * CIE.x[i]; Y += R[i] * D65[i] * CIE.y[i]; Z += R[i] * D65[i] * CIE.z[i];
    n += D65[i] * CIE.y[i];
  }
  X /= n; Y /= n; Z /= n;
  return [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.2040 * Y + 1.0570 * Z];
}

const built = PIGMENTS.map((p) => {
  const R = LAMBDA.map(p.R);
  const rgb = linearRgb(R);
  return Object.assign({}, p, {
    K31: R.map((r) => invert(r, p.S)), S31: R.map(() => p.S), rgb,
    // No paint is perfectly black in any channel, and saturated ones even
    // fall slightly outside sRGB. A 2% floor keeps K finite.
    K3: rgb.map((r) => invert(PS.clamp(r, 0.02, 0.97), p.S)), S3: [p.S, p.S, p.S]
  });
});
module.exports = { built };

if (require.main !== module) return;
if (process.argv.includes('--print')) {
  for (const p of built) console.log(p.name.padEnd(22), PS.color.rgbToHex(p.rgb.map((v) => PS.color.linearToSrgb(PS.clamp(v, 0, 1)))));
  return;
}

const quote = (s) => "'" + s.replace(/\u2019/g, '\\u2019') + "'";
const list = (a, d) => '[' + a.map((v) => v.toFixed(d)).join(', ') + ']';

/** Replace the text between the generated-data markers of a file. */
function splice(file, body) {
  const full = path.join(ROOT, file), text = fs.readFileSync(full, 'utf8');
  const open = /( *)\/\/ <generated[^\n]*\n/, m = text.match(open), end = text.indexOf('// </generated>');
  if (!m || end < 0) throw new Error('markers not found in ' + file);
  fs.writeFileSync(full, text.slice(0, m.index + m[0].length) + body + m[1] + text.slice(end));
  console.log('wrote', file);
}
splice('assets/spectral_pigments.json.js', built.map((p) =>
  `    {\n      name: ${quote(p.name)},\n      // ${p.note}\n      K: ${list(p.K31, 3).replace(/ /g, '')},\n      S: ${list(p.S31, 2).replace(/ /g, '')}\n    }`).join(',\n') + '\n');
splice('lib/pigments.js', built.map((p) =>
  `    {\n      name: ${quote(p.name)},\n      // ${p.note}\n      K: ${list(p.K3, 3)},\n      S: ${list(p.S3, 2)},\n      density: ${p.density},\n      granulation: ${p.granulation}\n    }`).join(',\n') + '\n');
