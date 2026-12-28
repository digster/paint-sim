'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FOUNDATION, SPECTRAL, load } = require('./helpers/load');

const PS = load(FOUNDATION.concat(SPECTRAL, ['lib/advanced/tonemap.js']));
const lin = (rgb) => rgb.map(PS.color.srgbToLinear);
const max = Math.max;

/** OKLCH: chroma C (0 = grey) and hue in degrees (yellow ~105, green ~145, blue ~260). */
function lch(rgb) {
  const [r, g, b] = lin(rgb);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { C: Math.hypot(A, B), h: (Math.atan2(B, A) * 180 / Math.PI + 360) % 360 };
}
const rgbMix = (a, b, t) => PS.km.mix([PS.pigments.byName(a), PS.pigments.byName(b)], [1 - t, t]);
const specMix = (a, b, t) => PS.spectralKm.mix([PS.spectralKm.byName(a), PS.spectralKm.byName(b)], [1 - t, t]);

test('multiply mixing is not the same thing as averaging', () => {
  const yellow = PS.color.hexToRgb('#ffdd00'), blue = PS.color.hexToRgb('#1844aa');
  const mul = PS.color.mixMultiply(yellow, blue, 0.5), avg = PS.color.mixLinear(yellow, blue, 0.5);
  assert.ok(mul.some((v, i) => Math.abs(v - avg[i]) > 0.1));
  assert.ok(mul[1] > mul[0] && mul[1] > mul[2], `green should win: ${mul}`);
  for (const [t, end] of [[0, yellow], [1, blue]]) {
    PS.color.mixMultiply(yellow, blue, t).forEach((v, i) => assert.ok(Math.abs(v - end[i]) < 0.04));
  }
});

test('both palettes describe the same pigments', () => {
  assert.equal(PS.pigments.LIST.length, PS.spectralKm.LIST.length);
  PS.pigments.LIST.forEach((p, i) => {
    const s = PS.spectralKm.LIST[i];
    assert.equal(p.name, s.name);
    const a = PS.pigments.swatch(p), b = PS.spectralKm.mix([s], [1]);
    assert.ok(max(...a.map((v, c) => Math.abs(v - b[c]))) < 0.17, `${p.name}: ${a} vs ${b}`);
    if (lch(b).C > 0.05) assert.ok(Math.abs(lch(a).h - lch(b).h) < 12, p.name);
  });
});

test('the committed palettes match tools/build_pigments.js', () => {
  const { built } = require('../tools/build_pigments.js');
  built.forEach((p, i) => {
    p.K31.forEach((k, j) => assert.ok(Math.abs(k - PS.spectralKm.LIST[i].K[j]) < 1e-3));
    p.K3.forEach((k, j) => assert.ok(Math.abs(k - PS.pigments.LIST[i].K[j]) < 1e-3));
    assert.equal(p.density, PS.pigments.LIST[i].density);
  });
});

test('pigments look like their names', () => {
  for (const [name, lo, hi] of [['Hansa Yellow', 95, 115], ['Quinacridone Magenta', 330, 360],
    ['Phthalo Blue', 245, 265], ['Ultramarine Blue', 262, 290], ['Burnt Sienna', 20, 50], ['Viridian', 145, 175]]) {
    const h = lch(PS.spectralKm.mix([PS.spectralKm.byName(name)], [1])).h;
    assert.ok(h >= lo && h <= hi, `${name}: hue ${h.toFixed(0)}`);
  }
});

test('yellow + ultramarine: green in the spectral model, grey in the per-RGB one', () => {
  const s = lch(specMix('Hansa Yellow', 'Ultramarine Blue', 0.4));
  const r = lch(rgbMix('Hansa Yellow', 'Ultramarine Blue', 0.5));
  assert.ok(s.h > 125 && s.h < 180 && s.C > 0.05, `spectral hue ${s.h} chroma ${s.C}`);
  assert.ok(r.C < 0.02, `per-RGB chroma ${r.C}`);
});

test('yellow + phthalo blue: green in both models', () => {
  for (const c of [specMix, rgbMix].map((f) => lch(f('Hansa Yellow', 'Phthalo Blue', 0.4)))) {
    assert.ok(c.h > 125 && c.h < 170 && c.C > 0.1, `hue ${c.h} chroma ${c.C}`);
  }
});

test('burnt sienna + ultramarine neutralise to grey', () => {
  assert.ok(lch(specMix('Burnt Sienna', 'Ultramarine Blue', 0.4)).C < 0.04);
});

test('spectral upsampling round-trips greys, primaries and random colours', () => {
  const colours = ['#ffffff', '#c0c0c0', '#808080', '#101010', '#000000', '#ff0000', '#00ff00', '#0000ff',
    '#ffff00', '#00ffff', '#ff00ff', '#48a8ff', '#ffdd00', '#f7f2e6'].map(PS.color.hexToRgb);
  const rnd = PS.rng(7);
  for (let i = 0; i < 200; i++) colours.push([rnd(), rnd(), rnd()]);
  for (const c of colours) {
    const back = PS.spectral.roundTripSrgb(c);
    const err = max(...c.map((v, i) => Math.abs(v - back[i])));
    assert.ok(err < 0.03, `${PS.color.rgbToHex(c)} -> ${PS.color.rgbToHex(back)}`);
  }
});

test('upsampled spectra are physical reflectances', () => {
  for (const c of [[1, 1, 1], [0, 0, 0], [1, 0, 0], [0.2, 0.9, 0.1]]) {
    assert.ok(PS.spectral.upsample(c).every((v) => v >= 0 && v <= 1));
  }
});

test('a grey upsamples to a flat spectrum', () => {
  const s = PS.spectral.upsample([0.5, 0.5, 0.5]);
  assert.ok(max(...s) - Math.min(...s) < 0.02);
});

test('every tonemap keeps white paper white and is monotonic', () => {
  for (const mode of ['linear', 'reinhard', 'aces']) for (const exposure of [1, 2, 6]) {
    const f = PS.tonemap.curve(mode, exposure);
    assert.ok(Math.abs(f(1) - 1) < 1e-6, `${mode} x${exposure}: white -> ${f(1)}`);
    let prev = -1;
    for (let v = 0; v <= 1; v += 0.01) { assert.ok(f(v) >= prev - 1e-9); prev = f(v); }
  }
  const f = PS.tonemap.curve('linear', 1);
  assert.equal(f(0.37), 0.37);
});

test('chromatic adaptation maps white to white', () => {
  const M = PS.tonemap.adaptation('D50', 'D65');
  const out = PS.tonemap.apply3(M, PS.tonemap.WHITES.D50);
  out.forEach((v, i) => assert.ok(Math.abs(v - PS.tonemap.WHITES.D65[i]) < 1e-6));
});

// --- rendering --------------------------------------------------------------

function render(masses, opts) {
  const n = 1, f = (v) => Float32Array.of(v);
  const layers = masses.map(([name, m]) => ({ pigment: PS.pigments.byName(name), suspended: f(0), deposited: f(m) }));
  const img = { data: new Uint8ClampedArray(4), width: n, height: n };
  PS.render.composite({ paper: { height: f(1), baseColor: [0.97, 0.95, 0.9] }, layers, w: 1, h: 1 }, img, opts);
  return Array.from(img.data);
}

test('pigments in one cell mix; the order of the palette does not matter', () => {
  const a = render([['Hansa Yellow', 0.3], ['Phthalo Blue', 0.2]]);
  const b = render([['Phthalo Blue', 0.2], ['Hansa Yellow', 0.3]]);
  assert.deepEqual(a, b);
  assert.ok(a[1] > a[0] && a[1] > a[2], `yellow and phthalo blue give green: ${a}`);
});

test('the fast renderer agrees with the readable K-M formula', () => {
  for (const p of PS.pigments.LIST) for (const m of [0.01, 0.1, 0.5, 3]) {
    const want = PS.km.compositeOver([0.97, 0.95, 0.9], p, m * PS.render.THICKNESS).map((v) => v * 255);
    render([[p.name, m]]).slice(0, 3).forEach((v, c) => assert.ok(Math.abs(v - want[c]) <= 1.5, `${p.name} ${m}`));
  }
});

test('very thick paint saturates instead of turning into NaN', () => {
  for (const p of PS.pigments.LIST) {
    const want = PS.pigments.swatch(p).map((v) => v * 255);
    render([[p.name, 5000]]).slice(0, 3).forEach((v, c) => assert.ok(Math.abs(v - want[c]) <= 2, p.name));
    assert.ok(PS.km.compositeOver([1, 1, 1], p, 1e5).every(Number.isFinite));
  }
  const s = PS.spectralKm.LIST[0];
  assert.ok(PS.spectralKm.compositeOver(new Float32Array(31).fill(1), s.K, s.S, 1e5).every(Number.isFinite));
});
