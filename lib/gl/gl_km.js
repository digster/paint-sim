/* =============================================================================
 * lib/gl/gl_km.js — Kubelka-Munk composite as a fragment shader.
 *
 * The CPU render.js composites per-pigment layers over the paper using KM
 * with an inline per-channel coth formula. We port the same math to the
 * fragment shader so the final display pass runs on the GPU.
 *
 * It draws ONE pigment, straight from the textures of lib/gl/gl_fluid.js. For a
 * whole palette mixed in one shader see lib/advanced/spectral_render.js.
 *
 * Public surface:
 *   PS.gl.km.composite({ gl, quadVAO, sim, pigment, paperBase, thicknessScale, sheen })
 *     sim:       from PS.gl.fluid.create
 *     pigment:   palette entry with K, S triples
 *     paperBase: sRGB triple
 *     -- draws to the currently bound framebuffer (usually the canvas).
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.gl && PS.render, 'gl_core.js and render.js must load before gl_km.js');
  const GL = PS.gl;
  const KM = (GL.km = {});

  const FS_KM = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    in vec2 v_uv;
    out vec4 outColor;

    uniform sampler2D uPaper;          // r: height, b: 0 under masking fluid
    uniform sampler2D uPigment;        // r: suspended, g: deposited
    uniform sampler2D uWater;          // r: depth
    uniform vec3 uPaperBase;           // paper base colour, sRGB
    uniform vec3 uPigmentK;            // K per channel
    uniform vec3 uPigmentS;            // S per channel
    uniform float uThicknessScale;
    uniform float uSheen;

    // sRGB transfer (piecewise). Identical to lib/color.js.
    float srgbToLinear(float c) {
      return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
    }
    float linearToSrgb(float l) {
      return l <= 0.0031308 ? 12.92 * l : 1.055 * pow(l, 1.0 / 2.4) - 0.055;
    }
    vec3 srgbToLinearV(vec3 c) {
      return vec3(srgbToLinear(c.r), srgbToLinear(c.g), srgbToLinear(c.b));
    }
    vec3 linearToSrgbV(vec3 l) {
      return vec3(linearToSrgb(l.r), linearToSrgb(l.g), linearToSrgb(l.b));
    }

    // Single-channel KM finite-thickness composite. 'below' is substrate
    // reflectance in linear light; returns the composited reflectance.
    float kmChannel(float below, float k, float s, float thickness) {
      s = max(s, 1e-6);
      float a = (k + s) / s;
      float b = sqrt(max(a * a - 1.0, 1e-6));
      // Some drivers overflow inside tanh for large inputs; past 10 it is 1.
      float c = b / tanh(min(b * s * thickness, 10.0));
      return clamp((1.0 - below * (a - c)) / (a - below + c), 0.0, 1.0);
    }

    void main() {
      vec4 paper = texture(uPaper, v_uv);
      float tex = 0.78 + 0.22 * paper.r;
      vec3 base = srgbToLinearV(uPaperBase) * tex;

      vec2 pig = texture(uPigment, v_uv).rg;
      float mass = (pig.r + pig.g) * uThicknessScale;
      vec3 color = mass < 1e-5 ? base : vec3(
        kmChannel(base.r, uPigmentK.r, uPigmentS.r, mass),
        kmChannel(base.g, uPigmentK.g, uPigmentS.g, mass),
        kmChannel(base.b, uPigmentK.b, uPigmentS.b, mass)
      );

      float w = texture(uWater, v_uv).r;
      if (w > 1e-4) {
        float k = uSheen * min(1.0, w);
        vec3 sheenCol = srgbToLinearV(uPaperBase);
        color = mix(color, sheenCol, k * 0.15);
      }

      // Masking fluid: a rubbery film on top of the paper.
      color = mix(vec3(0.62, 0.66, 0.60) * tex, color, smoothstep(0.3, 0.7, paper.b));

      outColor = vec4(linearToSrgbV(color), 1.0);
    }
  `;

  // One program per GL context, compiled on first use.
  const compiled = new WeakMap();
  function program(gl) {
    if (!compiled.has(gl)) {
      const prog = GL.compile(gl, GL.VS_DISPLAY, FS_KM), loc = {};
      ['uPaper', 'uPigment', 'uWater', 'uPaperBase', 'uPigmentK', 'uPigmentS', 'uThicknessScale', 'uSheen']
        .forEach(function (n) { loc[n] = gl.getUniformLocation(prog, n); });
      compiled.set(gl, { prog: prog, loc: loc });
    }
    return compiled.get(gl);
  }

  KM.composite = function (opts) {
    const gl = opts.gl, p = program(gl), loc = p.loc;
    gl.useProgram(p.prog);
    [['uPaper', opts.sim.paperTex], ['uPigment', opts.sim.pigment.readTex], ['uWater', opts.sim.water.readTex]]
      .forEach(function (t, unit) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, t[1]);
        gl.uniform1i(loc[t[0]], unit);
      });
    gl.uniform3fv(loc.uPaperBase, opts.paperBase);
    gl.uniform3fv(loc.uPigmentK, opts.pigment.K);
    gl.uniform3fv(loc.uPigmentS, opts.pigment.S);
    gl.uniform1f(loc.uThicknessScale, opts.thicknessScale != null ? opts.thicknessScale : PS.render.THICKNESS);
    gl.uniform1f(loc.uSheen, opts.sheen != null ? opts.sheen : 0.18);
    GL.drawFullscreen(gl, opts.quadVAO);
  };

})();
