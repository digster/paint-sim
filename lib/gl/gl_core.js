/* =============================================================================
 * lib/gl/gl_core.js — WebGL2 helpers for the ping-pong sim.
 *
 * The CPU sim kept its state in Float32Arrays; the GPU sim keeps it in
 * R32F or RG32F textures and runs each step as a fullscreen fragment
 * shader reading from a source texture and writing to a framebuffer-bound
 * destination texture. Between passes we swap references — "ping-pong".
 *
 * Public surface:
 *   PS.gl.init(canvas)                       -> { gl, quadVAO }
 *   PS.gl.compile(gl, vsSource, fsSource)    -> WebGLProgram
 *   PS.gl.createTex(gl, w, h, format)        -> WebGLTexture
 *   PS.gl.createFBO(gl, tex)                 -> WebGLFramebuffer
 *   PS.gl.makePingPong(gl, w, h, format)     -> { readTex, writeTex, readFBO, writeFBO, swap() }
 *   PS.gl.drawFullscreen(gl, quadVAO)        -- helper after you've bound a program + uniforms
 *
 * Two shared vertex shaders draw the fullscreen quad:
 *   PS.gl.VS          for sim passes (texture -> texture)
 *   PS.gl.VS_DISPLAY  for the final pass (texture -> canvas), which flips Y
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before gl/gl_core.js');

  const GL = (PS.gl = PS.gl || {});

  // Shared vertex shader: emits clip-space positions and UVs for a fullscreen
  // triangle strip (4 verts). The quad-VAO we build is filled with a static
  // 4-vertex strip in [-1, 1].
  GL.VS = `#version 300 es
    in vec2 a_pos;
    out vec2 v_uv;
    void main() {
      v_uv = a_pos * 0.5 + 0.5;
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }
  `;

  // Display variant. Sim fields keep row 0 at the TOP of the page, like every
  // Float32Array and pointer coordinate in the project. GL puts v = 0 at the
  // BOTTOM of the canvas. Sim passes read and write in the same orientation, so
  // they never notice; the pass that reaches the screen has to flip, or paint
  // laid at the top of the page shows up at the bottom.
  GL.VS_DISPLAY = `#version 300 es
    in vec2 a_pos;
    out vec2 v_uv;
    void main() {
      v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
      gl_Position = vec4(a_pos, 0.0, 1.0);
    }
  `;

  // -------------------------------------------------------------------------
  // init — create a WebGL2 context + the shared quad VAO.
  // -------------------------------------------------------------------------

  GL.init = function (canvas) {
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 is required. Your browser may need an update.');
    // R32F render targets require the EXT_color_buffer_float extension.
    // WebGL2 on all evergreen browsers in 2026 supports this.
    const ext = gl.getExtension('EXT_color_buffer_float');
    if (!ext) {
      console.warn('EXT_color_buffer_float not available; float render targets may fail.');
    }

    // Build the shared quad VAO: two triangles via TRIANGLE_STRIP.
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1,   1, -1,   -1, 1,   1, 1
    ]), gl.STATIC_DRAW);
    // a_pos is attribute 0 by convention — we bind its location before
    // linking each program (see compile()).
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    return { gl: gl, quadVAO: vao };
  };

  // -------------------------------------------------------------------------
  // compile — compile + link a program. Throws with a readable message on
  // failure including line numbers so shader typos are easy to locate.
  // -------------------------------------------------------------------------

  function compileShader(gl, kind, source) {
    const s = gl.createShader(kind);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s);
      const lines = source.split('\n').map(function (ln, i) {
        return String(i + 1).padStart(3, ' ') + '  ' + ln;
      }).join('\n');
      throw new Error('shader compile failed:\n' + log + '\n---\n' + lines);
    }
    return s;
  }

  GL.compile = function (gl, vsSource, fsSource) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    // Bind a_pos to attribute 0 so the shared quad VAO works with every
    // program — no per-program attribute location lookup in the hot path.
    gl.bindAttribLocation(prog, 0, 'a_pos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('program link failed: ' + gl.getProgramInfoLog(prog));
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return prog;
  };

  // -------------------------------------------------------------------------
  // createTex — create a texture of the given format. Formats accepted:
  //   'R32F'  -- 1-channel float (used for scalar fields)
  //   'RG32F' -- 2-channel float (used for velocity pairs)
  //   'RGBA32F'
  // -------------------------------------------------------------------------

  const FMT = {
    R32F:   ['R32F',   'RED',  'FLOAT'],
    RG32F:  ['RG32F',  'RG',   'FLOAT'],
    RGBA32F:['RGBA32F','RGBA', 'FLOAT']
  };

  // 32-bit float textures are only filterable with OES_texture_float_linear.
  // Without it a LINEAR lookup is not an error: the texture counts as
  // "incomplete" and every sample silently returns zero, so the whole sim goes
  // blank. Many phones lack the extension, and 16-bit floats are filterable
  // everywhere, so we store those instead. The upload format stays gl.FLOAT:
  // WebGL2 converts Float32Array data to half floats on upload.
  const HALF = { R32F: 'R16F', RG32F: 'RG16F', RGBA32F: 'RGBA16F' };

  function internalFormat(gl, name) {
    return gl.getExtension('OES_texture_float_linear') ? name : HALF[name];
  }

  GL.createTex = function (gl, w, h, formatName, initialData) {
    const fmt = FMT[formatName];
    PS.assert(fmt, 'unknown texture format: ' + formatName);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl[internalFormat(gl, formatName)],
      w, h, 0, gl[fmt[1]], gl[fmt[2]],
      initialData || null
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
    return t;
  };

  // -------------------------------------------------------------------------
  // createFBO — attach a texture as COLOR_ATTACHMENT0.
  // -------------------------------------------------------------------------

  GL.createFBO = function (gl, tex) {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('incomplete FBO: 0x' + status.toString(16));
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fbo;
  };

  // -------------------------------------------------------------------------
  // makePingPong — pair of textures + FBOs with a swap() method.
  // -------------------------------------------------------------------------

  GL.makePingPong = function (gl, w, h, formatName, initialData) {
    const tA = GL.createTex(gl, w, h, formatName, initialData);
    const tB = GL.createTex(gl, w, h, formatName, null);
    const fA = GL.createFBO(gl, tA);
    const fB = GL.createFBO(gl, tB);
    const pp = {
      readTex: tA, writeTex: tB,
      readFBO: fA, writeFBO: fB,
      w: w, h: h,
      swap: function () {
        const t = pp.readTex; pp.readTex = pp.writeTex; pp.writeTex = t;
        const f = pp.readFBO; pp.readFBO = pp.writeFBO; pp.writeFBO = f;
      }
    };
    return pp;
  };

  // -------------------------------------------------------------------------
  // drawFullscreen — the caller has already bound a program, set uniforms,
  // and bound writeFBO as render target. This is just the draw call.
  // -------------------------------------------------------------------------

  GL.drawFullscreen = function (gl, quadVAO) {
    gl.bindVertexArray(quadVAO);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  };

})();
