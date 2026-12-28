/* =============================================================================
 * lib/gl/gl_km.js — Kubelka-Munk composite as a fragment shader.
 *
 * The CPU render.js composites per-pigment layers over the paper using KM
 * with an inline per-channel coth formula. We port the same math to the
 * fragment shader so the final display pass runs on the GPU.
 *
 * Simplification: this shader takes at most ONE pigment's (suspended+deposited)
 * field, for teaching. The real paint app would pass an array of textures
 * and a uniform-buffer of pigment K/S triples. Supporting that in WebGL2
 * means either uniform buffers with fixed max-layers or multiple render
 * passes — we do the latter in the advanced track.
 *
 * Public surface:
 *   PS.gl.km.init(gl)
 *   PS.gl.km.composite({gl, quadVAO, paperH, paperBase, pigmentK, pigmentS,
 *                       suspended, deposited, water, thicknessScale})
 *     -- draws to currently bound framebuffer (usually the default canvas).
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.gl, 'gl_core.js must load before gl_km.js');
  const GL = PS.gl;
  const KM = (GL.km = {});

  const FS_KM = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    in vec2 v_uv;
    out vec4 outColor;

    uniform sampler2D uPaperH;         // paper height (R)
    uniform sampler2D uSuspended;      // suspended pigment (R)
    uniform sampler2D uDeposited;      // deposited pigment (R)
    uniform sampler2D uWater;          // water height (R)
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
      float x = b * s * thickness;
      float ex = exp(x);
      float coth = (ex + 1.0 / ex) / (ex - 1.0 / ex + 1e-6);
      float denom = a - below + b * coth;
      float numer = 1.0 - below * (a - b * coth);
      return clamp(denom != 0.0 ? numer / denom : below, 0.0, 1.0);
    }

    void main() {
      float ph = texture(uPaperH, v_uv).r;
      float tex = 0.78 + 0.22 * ph;
      vec3 base = srgbToLinearV(uPaperBase) * tex;

      float mass = (texture(uSuspended, v_uv).r + texture(uDeposited, v_uv).r) * uThicknessScale;
      vec3 color = vec3(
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

      outColor = vec4(linearToSrgbV(color), 1.0);
    }
  `;

  let prog, loc;
  KM.init = function (gl) {
    prog = GL.compile(gl, GL.VS_DISPLAY, FS_KM);
    loc = {};
    ['uPaperH','uSuspended','uDeposited','uWater','uPaperBase',
     'uPigmentK','uPigmentS','uThicknessScale','uSheen'].forEach(function (n) {
      loc[n] = gl.getUniformLocation(prog, n);
    });
  };

  KM.composite = function (opts) {
    const gl = opts.gl;
    const vao = opts.quadVAO;
    gl.useProgram(prog);

    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, opts.paperH);
    gl.uniform1i(loc.uPaperH, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, opts.suspended);
    gl.uniform1i(loc.uSuspended, 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, opts.deposited);
    gl.uniform1i(loc.uDeposited, 2);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, opts.water);
    gl.uniform1i(loc.uWater, 3);

    gl.uniform3fv(loc.uPaperBase, opts.paperBase);
    gl.uniform3fv(loc.uPigmentK, opts.pigmentK);
    gl.uniform3fv(loc.uPigmentS, opts.pigmentS);
    gl.uniform1f(loc.uThicknessScale, opts.thicknessScale != null ? opts.thicknessScale : PS.render.THICKNESS);
    gl.uniform1f(loc.uSheen, opts.sheen != null ? opts.sheen : 0.18);

    GL.drawFullscreen(gl, vao);
  };

})();
