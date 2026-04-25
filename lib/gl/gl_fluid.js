/* =============================================================================
 * lib/gl/gl_fluid.js — the shallow-water + pigment-advect passes as
 * WebGL2 fragment shaders.
 *
 * Mirrors the CPU fluid.js + pigment_layer.advect() exactly:
 *
 *   pass 1:  u, v  <- advected by current velocity (self-advect)
 *   pass 2:  H     <- advected by velocity
 *   pass 3:  u, v  <- receive gravity + ∇H force + viscous damping
 *   pass 4:  susp  <- advected by velocity
 *
 * We store:
 *   uv     -- RG32F  (velocity pair, ping-pong)
 *   H      -- R32F   (water height, ping-pong)
 *   susp   -- R32F per pigment (ping-pong)
 *
 * Each pass is a fullscreen quad that reads a source texture and writes
 * a destination texture. After each pass we swap the ping-pong's read/write
 * refs via pp.swap().
 *
 * Public surface:
 *   PS.gl.fluid.init(gl)
 *   PS.gl.fluid.step({gl, quadVAO, uv, H, dt, tiltX, tiltY, visc})
 *   PS.gl.fluid.advectField({gl, quadVAO, src, uv, dt})  -- ping-pong for pigment
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.gl, 'gl_core.js must load before gl_fluid.js');
  const GL = PS.gl;
  const FL = (GL.fluid = {});

  // Fragment shaders. The VS comes from PS.gl.VS. All shaders assume a 2D
  // texture coordinate `v_uv` in [0, 1] from the vertex stage.

  const FS_ADVECT_RG = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    in vec2 v_uv;
    out vec4 outColor;

    uniform sampler2D uField;   // field to be advected (RG)
    uniform sampler2D uVel;     // velocity field (RG)
    uniform vec2  uTexel;       // 1 / texture size
    uniform float uDt;

    void main() {
      vec2 vel = texture(uVel, v_uv).xy;
      // Back-trace in pixel space. Convert velocity from cells/sec to UV/sec
      // by multiplying by uTexel (since 1 cell = uTexel in UV).
      vec2 prevUV = v_uv - vel * uDt * uTexel;
      vec2 val = texture(uField, prevUV).xy;
      outColor = vec4(val, 0.0, 1.0);
    }
  `;

  const FS_ADVECT_R = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    in vec2 v_uv;
    out vec4 outColor;

    uniform sampler2D uField;   // scalar field (R)
    uniform sampler2D uVel;
    uniform vec2  uTexel;
    uniform float uDt;

    void main() {
      vec2 vel = texture(uVel, v_uv).xy;
      vec2 prevUV = v_uv - vel * uDt * uTexel;
      float val = texture(uField, prevUV).r;
      outColor = vec4(val, 0.0, 0.0, 1.0);
    }
  `;

  const FS_FORCES = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    in vec2 v_uv;
    out vec4 outColor;

    uniform sampler2D uVel;     // current velocity (RG)
    uniform sampler2D uH;       // water height (R)
    uniform vec2  uTexel;
    uniform float uDt;
    uniform float uVisc;
    uniform vec2  uTilt;        // (tiltX, tiltY) radians, small-angle
    uniform float uGravity;
    uniform float uPressureK;   // pressure coefficient (matches CPU kp)

    void main() {
      vec2 vel = texture(uVel, v_uv).xy;
      float h  = texture(uH, v_uv).r;

      // Central-difference gradient of H.
      float hL = texture(uH, v_uv - vec2(uTexel.x, 0.0)).r;
      float hR = texture(uH, v_uv + vec2(uTexel.x, 0.0)).r;
      float hU = texture(uH, v_uv - vec2(0.0, uTexel.y)).r;
      float hD = texture(uH, v_uv + vec2(0.0, uTexel.y)).r;
      vec2 gradH = vec2(hR - hL, hD - hU) * 0.5;

      // Forces: gravity (from tilt) and pressure (wanting to level).
      vec2 acc = uGravity * uTilt - uPressureK * gradH;
      // Only accelerate if there's water here; otherwise strongly damp.
      if (h > 1e-4) {
        vel += acc * uDt;
        vel *= max(0.0, 1.0 - uVisc * uDt);
      } else {
        vel *= 0.5;
      }
      outColor = vec4(vel, 0.0, 1.0);
    }
  `;

  let progAdvectRG, progAdvectR, progForces;
  // Cached uniform locations — looked up once at init, so the hot path
  // is just gl.uniform*() with known integer locations.
  const loc = {};

  function getLoc(gl, prog, names) {
    const out = {};
    for (const n of names) out[n] = gl.getUniformLocation(prog, n);
    return out;
  }

  FL.init = function (gl) {
    progAdvectRG = GL.compile(gl, GL.VS, FS_ADVECT_RG);
    progAdvectR  = GL.compile(gl, GL.VS, FS_ADVECT_R);
    progForces   = GL.compile(gl, GL.VS, FS_FORCES);
    loc.advectRG = getLoc(gl, progAdvectRG, ['uField', 'uVel', 'uTexel', 'uDt']);
    loc.advectR  = getLoc(gl, progAdvectR,  ['uField', 'uVel', 'uTexel', 'uDt']);
    loc.forces   = getLoc(gl, progForces, [
      'uVel', 'uH', 'uTexel', 'uDt', 'uVisc', 'uTilt', 'uGravity', 'uPressureK'
    ]);
  };

  // -------------------------------------------------------------------------
  // step — runs the four passes in order. Caller provides ping-pong pairs
  // for uv and H. After step(), uv.readTex and H.readTex hold the updated
  // fields.
  // -------------------------------------------------------------------------

  FL.step = function (opts) {
    const gl = opts.gl;
    const vao = opts.quadVAO;
    const uv = opts.uv;
    const H  = opts.H;
    const dt = opts.dt;
    const texelX = 1 / uv.w;
    const texelY = 1 / uv.h;

    gl.viewport(0, 0, uv.w, uv.h);

    // ---- pass 1: velocity self-advect ---------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, uv.writeFBO);
    gl.useProgram(progAdvectRG);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, uv.readTex);
    gl.uniform1i(loc.advectRG.uField, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, uv.readTex);
    gl.uniform1i(loc.advectRG.uVel, 1);
    gl.uniform2f(loc.advectRG.uTexel, texelX, texelY);
    gl.uniform1f(loc.advectRG.uDt, dt);
    GL.drawFullscreen(gl, vao);
    uv.swap();

    // ---- pass 2: water-height advect ----------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, H.writeFBO);
    gl.useProgram(progAdvectR);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, H.readTex);
    gl.uniform1i(loc.advectR.uField, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, uv.readTex);
    gl.uniform1i(loc.advectR.uVel, 1);
    gl.uniform2f(loc.advectR.uTexel, texelX, texelY);
    gl.uniform1f(loc.advectR.uDt, dt);
    GL.drawFullscreen(gl, vao);
    H.swap();

    // ---- pass 3: forces + damping on velocity -------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, uv.writeFBO);
    gl.useProgram(progForces);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, uv.readTex);
    gl.uniform1i(loc.forces.uVel, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, H.readTex);
    gl.uniform1i(loc.forces.uH, 1);
    gl.uniform2f(loc.forces.uTexel, texelX, texelY);
    gl.uniform1f(loc.forces.uDt, dt);
    gl.uniform1f(loc.forces.uVisc, opts.viscosity);
    gl.uniform2f(loc.forces.uTilt, opts.tiltX || 0, opts.tiltY || 0);
    gl.uniform1f(loc.forces.uGravity, opts.gravity != null ? opts.gravity : 9.8);
    gl.uniform1f(loc.forces.uPressureK, 5.0);
    GL.drawFullscreen(gl, vao);
    uv.swap();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  // -------------------------------------------------------------------------
  // advectField — run the scalar-field advect pass on an arbitrary
  // ping-pong pair (e.g. pigment suspended). Leaves the result in
  // field.readTex after a swap.
  // -------------------------------------------------------------------------

  FL.advectField = function (opts) {
    const gl = opts.gl;
    const vao = opts.quadVAO;
    const f = opts.field;
    const uv = opts.uv;

    gl.viewport(0, 0, f.w, f.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.writeFBO);
    gl.useProgram(progAdvectR);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, f.readTex);
    gl.uniform1i(loc.advectR.uField, 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, uv.readTex);
    gl.uniform1i(loc.advectR.uVel, 1);
    gl.uniform2f(loc.advectR.uTexel, 1 / f.w, 1 / f.h);
    gl.uniform1f(loc.advectR.uDt, opts.dt);
    GL.drawFullscreen(gl, vao);
    f.swap();

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

})();
