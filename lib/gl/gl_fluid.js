/* =============================================================================
 * lib/gl/gl_fluid.js — the whole watercolour simulation as fragment shaders.
 *
 * Every pass is a CPU function from lib/ translated to "one fragment per cell":
 *
 *   pass         CPU original                    writes
 *   capillary    PS.capillary.step               water
 *   forces       fluid.js: gravity, ∇H, damping  velocity
 *   project      (optional) pressure projection  velocity
 *   transport    PS.grid.transport               water
 *   selfAdvect   fluid.js: advectField           velocity
 *   transport    PS.pigmentLayer.advect          pigment
 *   migrate      PS.pigmentLayer.edgeMigrate     pigment
 *   react        PS.pigmentLayer.lift + settle   pigment
 *   evaporate    PS.capillary.evaporate          water
 *
 * Nothing is read back to the CPU between passes. tests/browser/gl_fluid.test.js
 * runs both versions on the same scene and compares the fields.
 *
 * The one real translation is from SCATTER to GATHER. The CPU visits each wall
 * between two cells once and updates both sides. A fragment can only write its
 * own cell, so it visits its four walls and adds up what comes in and goes out.
 * Both neighbours compute the same flux with opposite signs, so mass is still
 * conserved.
 *
 * Textures:
 *   water     R32F    depth
 *   velocity  RG32F   cells per second
 *   pigment   RG32F   r: suspended, g: deposited (one pigment)
 *   paper     RGBA32F r: height, g: absorbency, b: 1 = paper, 0 = masked off
 *
 * Public surface:
 *   PS.gl.fluid.create(gl, quadVAO, w, h, paper, mask) -> sim
 *     mask: optional Float32Array, 0 where masking fluid blocks all flow
 *   sim.setMask(mask)       replace the mask while the sim is running
 *   sim.stamp(params)       queue one brush stamp (same params as PS.brush.stamp)
 *   sim.step(dt, params)    params: { capRate, viscosity, tiltX, tiltY, edge,
 *                             lift, settling, evap, density, granulation,
 *                             projection (Jacobi sweeps, default 0) }
 *   sim.water / .velocity / .pigment   ping-pong pairs; .readTex is current
 *   sim.paperTex
 *   sim.read(pair, channel) -> Float32Array   slow, for tests and rare checks
 *   sim.finish()            wait for the GPU, so a timer measures real work
 *   sim.clear(), sim.dispose()
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.gl, 'gl_core.js must load before gl_fluid.js');
  const GL = PS.gl;
  const FL = (GL.fluid = {});

  // Shared by all passes. We address cells with texelFetch, by integer
  // coordinates, because every pass except selfAdvect wants exact cell values.
  const HEAD = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    out vec4 o;
    uniform sampler2D uWater, uVel, uPig, uPaper, uAux;
    uniform float uDt;

    ivec2 cell()          { return ivec2(gl_FragCoord.xy); }
    float water(ivec2 p)  { return texelFetch(uWater, p, 0).r; }
    vec2  vel(ivec2 p)    { return texelFetch(uVel, p, 0).rg; }
    vec4  paper(ivec2 p)  { return texelFetch(uPaper, p, 0); }

    // Can anything be there at all? False off the page and under masking fluid.
    bool open(ivec2 p) {
      ivec2 size = textureSize(uPaper, 0);
      return p.x >= 0 && p.y >= 0 && p.x < size.x && p.y < size.y && paper(p).b > 0.5;
    }
    const ivec2 SIDE[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
  `;

  const PASSES = {
    // Brush: add up to 32 soft discs. Same falloff as PS.brush.stamp.
    stamp: `
      uniform vec4 uDisc[32];            // x, y, radius, hardness
      uniform float uAmount[32];
      uniform int uCount;
      uniform sampler2D uField;
      void main() {
        ivec2 p = cell();
        vec4 f = texelFetch(uField, p, 0);
        if (open(p)) {
          for (int i = 0; i < uCount; i++) {
            float r = uDisc[i].z, core = r * uDisc[i].w;
            float d = distance(vec2(p), uDisc[i].xy);
            if (d > r) continue;
            float t = d <= core ? 0.0 : (d - core) / (r - core + 1e-6);
            f.r += uAmount[i] * (1.0 - t * t * (3.0 - 2.0 * t));
          }
        }
        o = f;
      }`,

    capillary: `
      uniform float uRate;
      const float DRY = 1e-3, FRONT = 0.2;       // see lib/capillary.js
      void main() {
        ivec2 p = cell();
        float here = water(p), a = paper(p).g, sum = 0.0;
        if (open(p)) for (int i = 0; i < 4; i++) {
          ivec2 q = p + SIDE[i];
          if (!open(q)) continue;
          float there = water(q);
          if (min(here, there) > DRY || max(here, there) > FRONT)
            sum += min(a, paper(q).g) * (there - here);
        }
        o = vec4(here + clamp(uRate * uDt, 0.0, 0.24) * sum, 0.0, 0.0, 1.0);
      }`,

    forces: `
      uniform vec2 uTilt;
      uniform float uVisc;
      float depth(ivec2 q, float fallback) { return open(q) ? water(q) : fallback; }
      void main() {
        ivec2 p = cell();
        vec2 v = vel(p);
        float h = water(p);
        if (h > 1e-4) {
          vec2 slope = 0.5 * vec2(depth(p + SIDE[0], h) - depth(p + SIDE[1], h),
                                  depth(p + SIDE[2], h) - depth(p + SIDE[3], h));
          v += (9.8 * uTilt - 5.0 * slope) * uDt;
        } else {
          v *= 0.5;
        }
        v *= max(0.0, 1.0 - uVisc * uDt);
        // The CPU measures the fastest cell and takes smaller steps when needed.
        // Finding a maximum is awkward on a GPU, so cap the speed instead: at a
        // quarter cell per step the four walls together can never drain more
        // than the cell holds.
        float cap = 0.25 / uDt;
        o = vec4(open(p) ? clamp(v, -cap, cap) : vec2(0.0), 0.0, 1.0);
      }`,

    // Conservative transport of the red channel; green (deposited) stays put.
    transport: `
      uniform sampler2D uField;
      void main() {
        ivec2 p = cell();
        vec4 f = texelFetch(uField, p, 0);
        if (open(p)) {
          vec2 v = vel(p);
          float change = 0.0;
          for (int i = 0; i < 4; i++) {
            ivec2 q = p + SIDE[i];
            if (!open(q)) continue;
            float outward = 0.5 * dot(v + vel(q), vec2(SIDE[i])) * uDt;
            change -= outward * (outward > 0.0 ? f.r : texelFetch(uField, q, 0).r);
          }
          f.r = max(0.0, f.r + change);
        }
        o = f;
      }`,

    selfAdvect: `
      void main() {
        ivec2 p = cell();
        vec2 size = vec2(textureSize(uVel, 0));
        vec2 v = texture(uVel, (vec2(p) + 0.5 - vel(p) * uDt) / size).rg;
        // Nothing may point into a wall.
        if (!open(p + SIDE[0]) || !open(p + SIDE[1])) v.x = 0.0;
        if (!open(p + SIDE[2]) || !open(p + SIDE[3])) v.y = 0.0;
        o = vec4(open(p) ? v : vec2(0.0), 0.0, 1.0);
      }`,

    migrate: `
      uniform float uStrength;
      void main() {
        ivec2 p = cell();
        vec4 f = texelFetch(uPig, p, 0);
        float h = water(p), change = 0.0;
        if (h > 1e-3) for (int i = 0; i < 4; i++) {
          ivec2 q = p + SIDE[i];
          if (!open(q)) continue;
          float hq = water(q);
          if (hq <= 1e-3) continue;
          float deep = (h + hq) / 0.6;
          float share = clamp((h - hq) * uStrength * 25.0 * uDt / (1.0 + deep * deep), -0.2, 0.2);
          change -= share * (share > 0.0 ? f.r : texelFetch(uPig, q, 0).r);
        }
        f.r += change;
        o = f;
      }`,

    react: `
      uniform float uLift, uSettle, uGranulation;
      void main() {
        ivec2 p = cell();
        vec4 f = texelFetch(uPig, p, 0);
        float h = water(p);
        if (h >= 0.05) {
          float up = f.g * min(1.0, uLift * h * uDt);
          f.g -= up; f.r += up;
        }
        bool wet = h > 1e-3;
        float part = uSettle * uDt * (wet ? 1.0 / (h + 0.5) : 1.5);
        if (wet) part *= max(0.0, 1.0 + (0.5 - paper(p).r) * 2.0 * uGranulation);
        float down = part >= 1.0 || (f.r < 1e-6 && part > 0.0) ? f.r : f.r * part;
        f.r -= down; f.g += down;
        o = f;
      }`,

    evaporate: `
      uniform float uDrop;
      void main() {
        float h = water(cell()) - uDrop;
        o = vec4(h < 1e-4 ? 0.0 : h, 0.0, 0.0, 1.0);
      }`,

    // --- optional pressure projection (see lib/advanced/stam.js) -------------
    // uAux holds r: pressure, g: divergence.
    divergence: `
      vec2 v2(ivec2 q, vec2 own) { return open(q) && water(q) > 1e-4 ? vel(q) : own; }
      void main() {
        ivec2 p = cell();
        vec2 v = vel(p);
        float d = water(p) > 1e-4
          ? -0.5 * (v2(p + SIDE[0], v).x - v2(p + SIDE[1], v).x + v2(p + SIDE[2], v).y - v2(p + SIDE[3], v).y)
          : 0.0;
        // Start from last frame's pressure: it is usually almost right already.
        o = vec4(texelFetch(uAux, p, 0).r, d, 0.0, 1.0);
      }`,
    pressure: `
      void main() {
        ivec2 p = cell();
        vec2 c = texelFetch(uAux, p, 0).rg;
        float sum = 0.0;
        for (int i = 0; i < 4; i++) {
          ivec2 q = p + SIDE[i];
          sum += open(q) ? texelFetch(uAux, q, 0).r : c.r;
        }
        o = vec4(water(p) > 1e-4 ? 0.25 * (sum + c.g) : 0.0, c.g, 0.0, 1.0);
      }`,
    subtract: `
      float pr(ivec2 q, float own) { return open(q) ? texelFetch(uAux, q, 0).r : own; }
      void main() {
        ivec2 p = cell();
        vec2 v = vel(p);
        if (water(p) > 1e-4) {
          float c = texelFetch(uAux, p, 0).r;
          v -= 0.5 * vec2(pr(p + SIDE[0], c) - pr(p + SIDE[1], c), pr(p + SIDE[2], c) - pr(p + SIDE[3], c));
        }
        o = vec4(v, 0.0, 1.0);
      }`
  };

  // Programs are compiled once per GL context and shared by its sims.
  const compiled = new WeakMap();
  function programs(gl) {
    if (compiled.has(gl)) return compiled.get(gl);
    const out = {};
    Object.keys(PASSES).forEach(function (name) {
      const prog = GL.compile(gl, GL.VS, HEAD + PASSES[name]);
      const loc = {};
      // Ask the program which uniforms it kept, instead of listing them twice.
      const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const u = gl.getActiveUniform(prog, i).name.replace('[0]', '');
        loc[u] = gl.getUniformLocation(prog, u);
      }
      out[name] = { prog: prog, loc: loc };
    });
    compiled.set(gl, out);
    return out;
  }

  FL.create = function (gl, quadVAO, w, h, paper, mask) {
    const P = programs(gl);
    const water = GL.makePingPong(gl, w, h, 'R32F');
    const velocity = GL.makePingPong(gl, w, h, 'RG32F');
    const pigment = GL.makePingPong(gl, w, h, 'RG32F');
    const aux = GL.makePingPong(gl, w, h, 'RG32F');

    const texels = new Float32Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      texels[4 * i] = paper.height[i];
      texels[4 * i + 1] = paper.absorbency[i];
      texels[4 * i + 2] = mask ? mask[i] : 1;
    }
    const paperTex = GL.createTex(gl, w, h, 'RGBA32F', texels);
    function setMask(m) {
      for (let i = 0; i < w * h; i++) texels[4 * i + 2] = m ? m[i] : 1;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, paperTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, texels);
    }

    // Run one pass into `target` and flip it. `set(loc)` adds extra uniforms.
    function run(name, target, dt, set, field) {
      const p = P[name], loc = p.loc;
      gl.useProgram(p.prog);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.writeFBO);
      gl.viewport(0, 0, w, h);
      function tex(unit, uniform, t) {
        if (loc[uniform] === undefined) return;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.uniform1i(loc[uniform], unit);
      }
      tex(0, 'uWater', water.readTex);
      tex(1, 'uVel', velocity.readTex);
      tex(2, 'uPig', pigment.readTex);
      tex(3, 'uPaper', paperTex);
      tex(4, 'uAux', aux.readTex);
      if (field) tex(5, 'uField', field.readTex);
      if (loc.uDt !== undefined) gl.uniform1f(loc.uDt, dt);
      if (set) set(loc);
      GL.drawFullscreen(gl, quadVAO);
      target.swap();
    }

    // --- brush ---------------------------------------------------------------
    const MAX = 32;
    const disc = new Float32Array(MAX * 4), wet = new Float32Array(MAX), dye = new Float32Array(MAX);
    let queued = 0;
    function flush() {
      if (queued === 0) return;
      const n = queued;
      queued = 0;
      [[water, wet], [pigment, dye]].forEach(function (job) {
        run('stamp', job[0], 0, function (loc) {
          gl.uniform4fv(loc.uDisc, disc);
          gl.uniform1fv(loc.uAmount, job[1]);
          gl.uniform1i(loc.uCount, n);
        }, job[0]);
      });
    }

    const pixels = new Float32Array(w * h * 4);
    function read(pair, channel) {
      flush();
      gl.bindFramebuffer(gl.FRAMEBUFFER, pair.readFBO);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, pixels);
      const out = new Float32Array(w * h);
      for (let i = 0; i < out.length; i++) out[i] = pixels[4 * i + (channel || 0)];
      return out;
    }

    return {
      w: w, h: h, water: water, velocity: velocity, pigment: pigment, paperTex: paperTex,
      setMask: setMask,

      stamp: function (p) {
        if (queued === MAX) flush();
        disc[4 * queued] = p.x; disc[4 * queued + 1] = p.y;
        disc[4 * queued + 2] = Math.max(0.5, p.radius);
        disc[4 * queued + 3] = PS.clamp(p.hardness != null ? p.hardness : 0.4, 0, 1);
        wet[queued] = p.water; dye[queued] = p.pigment;
        queued++;
      },

      step: function (dt, q) {
        flush();
        run('capillary', water, dt, function (l) { gl.uniform1f(l.uRate, q.capRate); });
        run('forces', velocity, dt, function (l) {
          gl.uniform2f(l.uTilt, q.tiltX || 0, q.tiltY || 0);
          gl.uniform1f(l.uVisc, q.viscosity);
        });
        if (q.projection > 0) {
          run('divergence', aux, dt);
          for (let i = 0; i < q.projection; i++) run('pressure', aux, dt);
          run('subtract', velocity, dt);
        }
        run('transport', water, dt, null, water);
        run('selfAdvect', velocity, dt);
        run('transport', pigment, dt, null, pigment);
        if (q.edge > 0) run('migrate', pigment, dt, function (l) { gl.uniform1f(l.uStrength, q.edge); });
        run('react', pigment, dt, function (l) {
          gl.uniform1f(l.uLift, q.lift || 0);
          gl.uniform1f(l.uSettle, q.settling * (q.density || 1));
          gl.uniform1f(l.uGranulation, q.granulation || 0);
        });
        run('evaporate', water, dt, function (l) { gl.uniform1f(l.uDrop, q.evap * dt); });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      },

      read: read,

      // GL calls only queue work. Asking for a pixel forces the queue to drain,
      // which is the one portable way to time the GPU.
      finish: function () {
        gl.bindFramebuffer(gl.FRAMEBUFFER, water.readFBO);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixels);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      },

      clear: function () {
        queued = 0;
        gl.clearColor(0, 0, 0, 0);
        [water, velocity, pigment, aux].forEach(function (p) {
          [p.readFBO, p.writeFBO].forEach(function (f) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, f);
            gl.clear(gl.COLOR_BUFFER_BIT);
          });
        });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      },

      dispose: function () {
        [water, velocity, pigment, aux].forEach(function (p) {
          gl.deleteTexture(p.readTex); gl.deleteTexture(p.writeTex);
          gl.deleteFramebuffer(p.readFBO); gl.deleteFramebuffer(p.writeFBO);
        });
        gl.deleteTexture(paperTex);
      }
    };
  };

})();
