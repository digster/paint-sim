/* =============================================================================
 * lib/advanced/spectral_render.js — 31-band Kubelka-Munk picture of a painting.
 *
 * Same steps as lib/render.js, but for 31 wavelengths instead of 3 channels:
 *
 *   masses of up to 8 pigments in a cell
 *     -> K(λ), S(λ) of the mixture           (mass-weighted sums)
 *     -> reflectance over the paper           (finite-thickness K-M)
 *     -> linear sRGB                          (sum against PS.spectral.TO_RGB)
 *     -> tone curve -> sRGB
 *
 * That is about ten times the work of the per-RGB version for every pixel, and
 * no pixel depends on another, so it is a perfect job for a fragment shader.
 * The simulation stays on the CPU. Each frame we upload the pigment masses as
 * two small float textures and let the GPU do the colour. As a bonus the GPU
 * interpolates the MASSES between cells before colouring them, so the picture
 * is smooth at any canvas size.
 *
 * The CPU version does the same math. It is the fallback without WebGL2, the
 * reference the tests compare the shader with, and the 16-bit exporter.
 *
 * Public surface:
 *   PS.spectralRender.create(canvas, { w, h, pigments, cpu }) -> renderer
 *     w, h      sim grid size
 *     pigments  spectral palette entries, at most 8
 *     cpu       true forces the CPU path
 *   renderer.backend                     'webgl2' | 'cpu'
 *   renderer.draw(scene, look)
 *   renderer.pixels16(scene, look, scale) -> { data: Uint16Array (rgb), w, h }
 *     scene: { layers, water, paper }    layers[i] uses pigments[i]
 *     look:  { tonemap, exposure }       see lib/advanced/tonemap.js
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.spectral && PS.tonemap && PS.render,
    'render.js, advanced/spectral.js and advanced/tonemap.js must load before spectral_render.js');

  const SR = (PS.spectralRender = {});
  const BANDS = 31;
  const SHEEN = 0.18 * 0.15;           // same wet sheen as lib/render.js
  const MODES = { linear: 0, reinhard: 1, aces: 2 };

  SR.create = function (canvas, opts) {
    PS.assert(opts.pigments.length <= 8, 'spectralRender: at most 8 pigments');
    if (!opts.cpu && PS.gl) {
      // Once a canvas has a WebGL context it can never get a 2D one, so find out
      // on a spare canvas whether WebGL2 works before touching the real one.
      const probe = document.createElement('canvas').getContext('webgl2');
      if (probe) return gpuRenderer(canvas, opts);
    }
    return cpuRenderer(canvas, opts);
  };

  // The paper is one flat spectrum; its texture only scales the brightness.
  function paperSpectrum(paper) {
    return PS.spectral.upsample(paper.baseColor.map(PS.color.srgbToLinear));
  }

  // ---------------------------------------------------------------------------
  // CPU
  // ---------------------------------------------------------------------------

  // Colour of one spot of the painting, as linear sRGB in `out`. `mass[l]` is
  // the amount of pigment l, already scaled to K-M thickness.
  function shade(mass, pigments, paperSpec, tex, out) {
    const T = PS.spectral.TO_RGB, tr = T[0], tg = T[1], tb = T[2];
    let r = 0, g = 0, b = 0;
    for (let k = 0; k < BANDS; k++) {
      let K = 0, S = 1e-6;
      for (let l = 0; l < pigments.length; l++) {
        const m = mass[l];
        if (m > 0) { K += m * pigments[l].K[k]; S += m * pigments[l].S[k]; }
      }
      const below = paperSpec[k] * tex;
      const a = 1 + K / S;
      const q = Math.sqrt(Math.max(a * a - 1, 1e-6));
      const c = q / Math.tanh(q * S);
      const R = (1 - below * (a - c)) / (a - below + c);
      r += tr[k] * R; g += tg[k] * R; b += tb[k] * R;
    }
    out[0] = r; out[1] = g; out[2] = b;
  }

  // Walk the painting at `scale` x the sim resolution and hand every pixel's
  // display-linear colour to `put(index, r, g, b)`.
  function renderCpu(scene, look, pigments, w, h, scale, put) {
    const W = Math.round(w * scale), H = Math.round(h * scale);
    const paper = scene.paper;
    const spec = paperSpectrum(paper);
    const base = PS.spectral.toLinearSrgb(spec);
    const tone = PS.tonemap.curve(look.tonemap, look.exposure);
    const mass = new Float32Array(pigments.length);
    const rgb = [0, 0, 0];

    // Only the pigments in use, with their two fields added together.
    const used = [];
    scene.layers.forEach(function (L, l) {
      if (!PS.grid.anyAbove(L.suspended, 1e-6) && !PS.grid.anyAbove(L.deposited, 1e-6)) return;
      const f = PS.grid.clone(L.suspended);
      PS.grid.add(f, L.deposited, 1);
      used.push({ l: l, field: f });
    });

    const sample = PS.grid.sampleBilinear;
    let i = 0;
    for (let y = 0; y < H; y++) {
      const sy = (y + 0.5) / scale - 0.5;
      for (let x = 0; x < W; x++, i++) {
        const sx = (x + 0.5) / scale - 0.5;
        const tex = 0.78 + 0.22 * sample(paper.height, w, h, sx, sy);
        let total = 0;
        for (let u = 0; u < used.length; u++) {
          const m = sample(used[u].field, w, h, sx, sy) * PS.render.THICKNESS;
          mass[used[u].l] = m;
          total += m;
        }
        if (total > 1e-5) shade(mass, pigments, spec, tex, rgb);
        else { rgb[0] = base[0] * tex; rgb[1] = base[1] * tex; rgb[2] = base[2] * tex; }

        const wet = scene.water ? sample(scene.water, w, h, sx, sy) : 0;
        const k = wet > 1e-4 ? SHEEN * Math.min(1, wet) : 0;
        put(i, tone(rgb[0] + (base[0] - rgb[0]) * k), tone(rgb[1] + (base[1] - rgb[1]) * k),
          tone(rgb[2] + (base[2] - rgb[2]) * k));
      }
    }
    return { w: W, h: H };
  }

  function pixels16(scene, look, pigments, w, h, scale) {
    const data = new Uint16Array(Math.round(w * scale) * Math.round(h * scale) * 3);
    const enc = function (v) { return Math.round(PS.color.linearToSrgb(v) * 65535); };
    const size = renderCpu(scene, look, pigments, w, h, scale, function (i, r, g, b) {
      data[3 * i] = enc(r); data[3 * i + 1] = enc(g); data[3 * i + 2] = enc(b);
    });
    return { data: data, w: size.w, h: size.h };
  }

  function cpuRenderer(canvas, opts) {
    const w = opts.w, h = opts.h, pigments = opts.pigments;
    const cx = canvas.getContext('2d');
    const sim = document.createElement('canvas');
    sim.width = w; sim.height = h;
    const simCx = sim.getContext('2d');
    const img = simCx.createImageData(w, h), d = img.data;
    const enc = PS.render.encode;
    return {
      backend: 'cpu',
      draw: function (scene, look) {
        renderCpu(scene, look, pigments, w, h, 1, function (i, r, g, b) {
          const p = 4 * i;
          d[p] = enc(r); d[p + 1] = enc(g); d[p + 2] = enc(b); d[p + 3] = 255;
        });
        simCx.putImageData(img, 0, 0);
        cx.imageSmoothingEnabled = true;
        cx.drawImage(sim, 0, 0, canvas.width, canvas.height);
      },
      pixels16: function (scene, look, scale) { return pixels16(scene, look, pigments, w, h, scale); }
    };
  }

  // ---------------------------------------------------------------------------
  // GPU
  // ---------------------------------------------------------------------------

  const FS = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    in vec2 v_uv;
    out vec4 outColor;

    uniform sampler2D uMassA;          // pigments 0-3, one per channel
    uniform sampler2D uMassB;          // pigments 4-7
    uniform sampler2D uPaperWater;     // r: paper height, g: water depth
    uniform vec4  uK[62];              // [band] for pigments 0-3, [band + 31] for 4-7
    uniform vec4  uS[62];
    uniform vec4  uBand[31];           // rgb: weights to linear sRGB, a: paper reflectance
    uniform vec3  uBase;               // bare paper, linear sRGB
    uniform float uThickness;
    uniform float uSheen;
    uniform int   uMode;               // 0 linear, 1 Reinhard, 2 ACES
    uniform float uExposure;

    vec3 curve(vec3 v) {
      if (uMode == 1) return v / (1.0 + v);
      return (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
    }
    vec3 tonemap(vec3 v) {
      v = max(v, 0.0);
      if (uMode == 0) return min(v, 1.0);
      return clamp(curve(v * uExposure) / curve(vec3(uExposure)), 0.0, 1.0);
    }
    vec3 toSrgb(vec3 l) {
      return mix(12.92 * l, 1.055 * pow(l, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l));
    }

    void main() {
      vec4 a = texture(uMassA, v_uv) * uThickness;
      vec4 b = texture(uMassB, v_uv) * uThickness;
      vec2 pw = texture(uPaperWater, v_uv).rg;
      float tex = 0.78 + 0.22 * pw.r;

      vec3 rgb = uBase * tex;
      if (dot(a, vec4(1.0)) + dot(b, vec4(1.0)) > 1e-5) {
        rgb = vec3(0.0);
        for (int k = 0; k < 31; k++) {
          float K = dot(a, uK[k]) + dot(b, uK[k + 31]);
          float S = dot(a, uS[k]) + dot(b, uS[k + 31]) + 1e-6;
          float below = uBand[k].a * tex;
          float m = 1.0 + K / S;
          float q = sqrt(max(m * m - 1.0, 1e-6));
          // Some drivers overflow inside tanh for large inputs; past 10 it is 1.
          float c = q / tanh(min(q * S, 10.0));
          rgb += uBand[k].rgb * ((1.0 - below * (m - c)) / (m - below + c));
        }
      }
      if (pw.g > 1e-4) rgb = mix(rgb, uBase, uSheen * min(1.0, pw.g));
      outColor = vec4(toSrgb(tonemap(rgb)), 1.0);
    }
  `;

  function gpuRenderer(canvas, opts) {
    const w = opts.w, h = opts.h, pigments = opts.pigments;
    const init = PS.gl.init(canvas), gl = init.gl;
    const prog = PS.gl.compile(gl, PS.gl.VS_DISPLAY, FS);
    const loc = {};
    ['uMassA', 'uMassB', 'uPaperWater', 'uK', 'uS', 'uBand', 'uBase', 'uThickness', 'uSheen', 'uMode', 'uExposure']
      .forEach(function (n) { loc[n] = gl.getUniformLocation(prog, n); });

    // Pigment tables never change: 31 bands x 8 pigments, four to a vec4.
    function table(key) {
      const t = new Float32Array(62 * 4);
      pigments.forEach(function (p, l) {
        for (let k = 0; k < BANDS; k++) t[((l >> 2) * BANDS + k) * 4 + (l & 3)] = p[key][k];
      });
      return t;
    }
    gl.useProgram(prog);
    gl.uniform4fv(loc.uK, table('K'));
    gl.uniform4fv(loc.uS, table('S'));
    gl.uniform1i(loc.uMassA, 0);
    gl.uniform1i(loc.uMassB, 1);
    gl.uniform1i(loc.uPaperWater, 2);
    gl.uniform1f(loc.uSheen, SHEEN);

    const n = w * h;
    const massA = new Float32Array(n * 4), massB = new Float32Array(n * 4);
    const paperWater = new Float32Array(n * 2);
    const texA = PS.gl.createTex(gl, w, h, 'RGBA32F', massA);
    const texB = PS.gl.createTex(gl, w, h, 'RGBA32F', massB);
    const texP = PS.gl.createTex(gl, w, h, 'RG32F', paperWater);
    let currentPaper = null;

    function setPaper(paper) {
      const spec = paperSpectrum(paper), T = PS.spectral.TO_RGB;
      const band = new Float32Array(BANDS * 4);
      for (let k = 0; k < BANDS; k++) {
        band[4 * k] = T[0][k]; band[4 * k + 1] = T[1][k]; band[4 * k + 2] = T[2][k];
        band[4 * k + 3] = spec[k];
      }
      gl.uniform4fv(loc.uBand, band);
      gl.uniform3fv(loc.uBase, PS.spectral.toLinearSrgb(spec));
      for (let i = 0; i < n; i++) paperWater[2 * i] = paper.height[i];
      currentPaper = paper;
    }

    // Interleave four pigments into one RGBA texture. A pigment that is not on
    // the page costs one scan of its fields and no copying.
    const filled = [];
    function gather(layers, first, out) {
      let changed = false;
      for (let j = 0; j < 4; j++) {
        const l = first + j, L = layers[l];
        const active = !!L && (PS.grid.anyAbove(L.suspended, 0) || PS.grid.anyAbove(L.deposited, 0));
        if (!active && !filled[l]) continue;          // was empty, still is
        const s = active && L.suspended, d = active && L.deposited;
        for (let i = 0, p = j; i < n; i++, p += 4) out[p] = active ? s[i] + d[i] : 0;
        filled[l] = active;
        changed = true;
      }
      return changed;
    }
    function upload(unit, tex, format, data) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, format, gl.FLOAT, data);
    }

    return {
      backend: 'webgl2',
      draw: function (scene, look) {
        gl.useProgram(prog);
        if (scene.paper !== currentPaper) setPaper(scene.paper);
        for (let i = 0; i < n; i++) paperWater[2 * i + 1] = scene.water ? scene.water[i] : 0;
        upload(0, texA, gl.RGBA, gather(scene.layers, 0, massA) && massA);
        upload(1, texB, gl.RGBA, gather(scene.layers, 4, massB) && massB);
        upload(2, texP, gl.RG, paperWater);
        gl.uniform1f(loc.uThickness, PS.render.THICKNESS);
        gl.uniform1i(loc.uMode, MODES[look.tonemap] || 0);
        gl.uniform1f(loc.uExposure, look.exposure);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        PS.gl.drawFullscreen(gl, init.quadVAO);
      },
      pixels16: function (scene, look, scale) { return pixels16(scene, look, pigments, w, h, scale); }
    };
  }

})();
