/* =============================================================================
 * lib/advanced/gpu_core.js — WebGPU helpers for compute-shader sim chapters.
 *
 * Analog of lib/gl/gl_core.js. The advanced track's GPU demos prefer WebGPU
 * compute pipelines (one thread per cell) over WebGL2 fragment shaders (one
 * fragment per cell). This module exposes the boring boilerplate so that each
 * demo's <script type="text/plain"> block stays focused on the kernels and
 * the binding layout, not on adapter / device / pipeline plumbing.
 *
 * Public surface:
 *   PS.gpu.init(canvas, info)             -> { device, context, format, info }
 *   PS.gpu.module(device, wgsl)           -> GPUShaderModule
 *   PS.gpu.computePipeline(device, mod, entry, constants) -> GPUComputePipeline
 *     constants: values for the shader's `override` declarations (optional)
 *   PS.gpu.renderPipeline(device, fragWgsl, format)
 *                                         -> { pipeline, vsModule, fsModule }
 *   PS.gpu.makeStorageTex(device, w, h, format) -> { tex, view }
 *   PS.gpu.makePingPong(device, w, h, format)
 *                                         -> { read, write, swap() }
 *   PS.gpu.writeTexture(device, tex, w, h, data, bytesPerPixel)
 *   PS.gpu.toHalf(x)                      -> IEEE 754 half-float bits (for rgba16float uploads)
 *   PS.gpu.dispatch(pass, pipeline, bindGroup, w, h, group=8)
 *   PS.gpu.fullscreenVS                   -> WGSL VS source for output passes
 *   PS.gpu.timer(device)                  -> { wrapPass(enc, body), readMs() }
 *
 * Caller pattern for a typical compute-only chapter:
 *
 *   const info = await PS.advanced.selectBackend();
 *   if (info.name !== 'webgpu') return runFallback();
 *   const { device, context, format } = PS.gpu.init(canvas, info);
 *   const stepMod  = PS.gpu.module(device, window.PS_SHADER.heat_diffuse);
 *   const stepPipe = PS.gpu.computePipeline(device, stepMod, 'main');
 *   const pp       = PS.gpu.makePingPong(device, W, H, 'r32float');
 *   ... build bind groups (one per direction of the ping-pong) ...
 *   PS.raf(() => {
 *     const enc = device.createCommandEncoder();
 *     const pass = enc.beginComputePass();
 *     PS.gpu.dispatch(pass, stepPipe, currentBG, W, H);
 *     pass.end();
 *     device.queue.submit([enc.finish()]);
 *     pp.swap();
 *   });
 *
 * The 'r32float'/'rg32float'/'rgba16float' formats listed below are all
 * storage-bindable in baseline WebGPU 2026; r32float is the natural choice
 * for scalar fields (height, density), rg32float for 2D vector fields
 * (velocity), rgba16float when we need three or four lanes at half cost.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before advanced/gpu_core.js');
  PS.assert(PS.advanced, 'advanced/caps.js must load before advanced/gpu_core.js');

  const G = (PS.gpu = PS.gpu || {});

  // ---------------------------------------------------------------------------
  // Shared fullscreen-quad VS in WGSL. Used by demos that compose a final
  // image (sampling a storage texture into the swap chain). Matches the role
  // of PS.gl.VS on the WebGL2 side.
  // ---------------------------------------------------------------------------

  G.fullscreenVS = /* wgsl */`
    struct VSOut {
      @builtin(position) pos : vec4<f32>,
      @location(0) uv : vec2<f32>,
    };
    @vertex
    fn main(@builtin(vertex_index) vid : u32) -> VSOut {
      // Two triangles covering [-1, 1]^2; UV is the [0,1] mapping.
      var verts = array<vec2<f32>, 6>(
        vec2<f32>(-1.0, -1.0), vec2<f32>( 1.0, -1.0), vec2<f32>(-1.0,  1.0),
        vec2<f32>(-1.0,  1.0), vec2<f32>( 1.0, -1.0), vec2<f32>( 1.0,  1.0)
      );
      let p = verts[vid];
      var out : VSOut;
      out.pos = vec4<f32>(p, 0.0, 1.0);
      // Clip space has +y up; sim fields have row 0 at the top, so flip.
      out.uv  = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
      return out;
    }
  `;

  // ---------------------------------------------------------------------------
  // init — configure the canvas's WebGPU context with the cached device from
  // PS.advanced.selectBackend(). The caller must already have awaited that
  // promise; we don't redo the probe here so each demo can decide what to do
  // synchronously when WebGPU is unavailable (fall back to WebGL2 / CPU).
  // ---------------------------------------------------------------------------

  G.init = function (canvas, info) {
    PS.assert(info && info.name === 'webgpu' && info.device,
      'PS.gpu.init expects an info object from selectBackend with name=webgpu');
    const device = info.device;
    const context = canvas.getContext('webgpu');
    PS.assert(context, 'canvas.getContext("webgpu") returned null');
    // The preferred swap-chain format varies by GPU (bgra8unorm on most desktops,
    // rgba8unorm on some mobiles). Querying it avoids a "format mismatch" error
    // when we build render pipelines that target the swap chain.
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({
      device: device,
      format: format,
      alphaMode: 'opaque'
    });
    return { device: device, context: context, format: format, info: info };
  };

  // ---------------------------------------------------------------------------
  // module / pipeline factories.
  //
  // We rely on `layout: 'auto'` so each demo's @group(0) layout is inferred
  // from the WGSL — keeping the host code small. This costs us cross-pipeline
  // bind-group-layout sharing, which we don't need for these demos.
  // ---------------------------------------------------------------------------

  G.module = function (device, wgslSource) {
    PS.assert(typeof wgslSource === 'string' && wgslSource.length > 0,
      'PS.gpu.module: wgslSource must be a non-empty string (did the .wgsl.js wrapper load?)');
    return device.createShaderModule({ code: wgslSource });
  };

  G.computePipeline = function (device, mod, entryPoint, constants) {
    return device.createComputePipeline({
      layout: 'auto',
      compute: { module: mod, entryPoint: entryPoint || 'main', constants: constants || {} }
    });
  };

  // renderPipeline builds a fullscreen-quad pipeline where the caller supplies
  // ONLY the fragment WGSL (using PS.gpu.fullscreenVS for the VS). Matches
  // the WebGL2 side's "shared VS, per-pass FS" pattern.
  G.renderPipeline = function (device, fragmentWgsl, format, entryPoint) {
    const vsMod = G.module(device, G.fullscreenVS);
    const fsMod = G.module(device, fragmentWgsl);
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex:   { module: vsMod, entryPoint: 'main' },
      fragment: {
        module: fsMod,
        entryPoint: entryPoint || 'main',
        targets: [{ format: format }]
      },
      primitive: { topology: 'triangle-list' }
    });
    return { pipeline: pipeline, vsModule: vsMod, fsModule: fsMod };
  };

  // ---------------------------------------------------------------------------
  // Storage textures — the GPU-side state for ping-pong sims.
  //
  // We always include STORAGE_BINDING (so kernels can write), TEXTURE_BINDING
  // (so render passes can sample the same data), COPY_DST (so we can upload
  // initial data), and COPY_SRC (so we can read back for HUD readouts).
  // ---------------------------------------------------------------------------

  G.makeStorageTex = function (device, w, h, format) {
    const tex = device.createTexture({
      size: [w, h, 1],
      format: format || 'rgba16float',
      usage:
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC
    });
    return { tex: tex, view: tex.createView(), w: w, h: h, format: format || 'rgba16float' };
  };

  G.makePingPong = function (device, w, h, format) {
    const a = G.makeStorageTex(device, w, h, format);
    const b = G.makeStorageTex(device, w, h, format);
    const pp = {
      read: a, write: b, w: w, h: h, format: a.format,
      swap: function () { const t = pp.read; pp.read = pp.write; pp.write = t; }
    };
    return pp;
  };

  // writeTexture uploads `data` (TypedArray) into the given texture. The
  // caller specifies bytesPerPixel because the format isn't queryable from
  // the GPUTexture handle in a stable cross-browser way.
  G.writeTexture = function (device, tex, w, h, data, bytesPerPixel) {
    device.queue.writeTexture(
      { texture: tex, mipLevel: 0, origin: { x: 0, y: 0, z: 0 } },
      data,
      { offset: 0, bytesPerRow: w * bytesPerPixel, rowsPerImage: h },
      { width: w, height: h, depthOrArrayLayers: 1 }
    );
  };

  // toHalf — encode one number as a 16-bit float. JavaScript only recently
  // gained Float16Array, so uploads to *16float textures are packed by hand
  // into a Uint16Array. Subnormals flush to zero, which paint will not miss.
  const f32 = new Float32Array(1);
  const bits = new Uint32Array(f32.buffer);
  G.toHalf = function (x) {
    f32[0] = x;
    const b = bits[0];
    const sign = (b >>> 16) & 0x8000;
    const exp = ((b >>> 23) & 0xff) - 112;         // re-bias 127 -> 15
    if (exp <= 0) return sign;
    if (exp >= 31) return sign | 0x7c00;
    return sign | (exp << 10) | ((b & 0x7fffff) >>> 13);
  };

  // ---------------------------------------------------------------------------
  // dispatch — the most-called helper in any demo. Computes the workgroup
  // grid as ceil(W/group) × ceil(H/group) and emits the dispatch call.
  //
  // Why 8 by default? An 8×8 = 64-thread workgroup matches a single GPU
  // warp/wavefront on most hardware; the chapter prose explains this.
  // ---------------------------------------------------------------------------

  G.dispatch = function (pass, pipeline, bindGroup, w, h, group) {
    const g = group || 8;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(w / g), Math.ceil(h / g), 1);
  };

  // ---------------------------------------------------------------------------
  // timer — opportunistic GPU timing. If the device was created with the
  // `timestamp-query` feature we use it; otherwise wrapPass is a no-op and
  // readMs returns NaN so callers can fall back to performance.now() deltas.
  //
  // Usage:
  //   const t = PS.gpu.timer(device);
  //   const enc = device.createCommandEncoder();
  //   t.wrapPass(enc, function (pass) { ...dispatch... });
  //   device.queue.submit([enc.finish()]);
  //   t.readMs().then(ms => hud.textContent = ms.toFixed(2) + ' ms');
  // ---------------------------------------------------------------------------

  G.timer = function (device) {
    const supported = device.features && device.features.has && device.features.has('timestamp-query');
    if (!supported) {
      return {
        supported: false,
        wrapPass: function (encoder, body) {
          const pass = encoder.beginComputePass();
          body(pass);
          pass.end();
        },
        readMs: function () { return Promise.resolve(NaN); }
      };
    }
    const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
    const resolveBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC
    });
    const readBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
    });
    let inflight = false;
    return {
      supported: true,
      wrapPass: function (encoder, body) {
        const pass = encoder.beginComputePass({
          timestampWrites: { querySet: querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 }
        });
        body(pass);
        pass.end();
        encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
        encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
      },
      readMs: async function () {
        if (inflight) return NaN;
        inflight = true;
        try {
          await readBuf.mapAsync(GPUMapMode.READ);
          const data = new BigUint64Array(readBuf.getMappedRange().slice(0));
          readBuf.unmap();
          // Timestamps are in ns. Convert to ms.
          return Number(data[1] - data[0]) / 1e6;
        } finally {
          inflight = false;
        }
      }
    };
  };

})();
