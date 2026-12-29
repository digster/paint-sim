/* The CPU code is the readable reference; the shaders must compute the same
 * numbers. These tests run the real kernels and compare them cell by cell. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, launch, open, pageUrl } = require('../helpers/browser');

// A page without a running demo, so nothing else is using the GPU.
const PAGE = 'advanced/index.html';
const SCRIPTS = ['lib/advanced/gpu_core.js', 'lib/advanced/aniso.js', 'lib/gl/gl_core.js',
  'shaders/wgsl/paper_diffuse_aniso.wgsl.js', 'shaders/glsl/paper_diffuse_aniso.frag.js'];
async function bench(browser) {
  const page = await open(browser, PAGE);
  for (const f of SCRIPTS) await page.addScriptTag({ url: pageUrl(f) });
  return page;
}

/** In-page: a scene with diagonal fibres plus the CPU answer after 40 steps. */
const SCENE = `
  const W = 64, H = 48, STEPS = 40, dPar = 0.85, dPer = 0.04, dt = 0.45;
  const fib = new Float32Array(W * H * 2), fibI8 = new Int8Array(W * H * 2);
  for (let i = 0; i < W * H; i++) {
    const a = 0.7 + 0.4 * Math.sin((i % W) * 0.1);
    fibI8[2 * i] = Math.round(Math.cos(a) * 127); fibI8[2 * i + 1] = Math.round(Math.sin(a) * 127);
    const x = fibI8[2 * i] / 127, y = fibI8[2 * i + 1] / 127, l = Math.hypot(x, y);
    fib[2 * i] = x / l; fib[2 * i + 1] = y / l;
  }
  const ink = new Float32Array(W * H);
  for (let y = 20; y < 26; y++) for (let x = 30; x < 36; x++) ink[y * W + x] = 0.9;
  let A = ink.slice(), B = new Float32Array(W * H);
  for (let s = 0; s < STEPS; s++) { PS.aniso.step(A, B, fib, W, H, dPar, dPer, dt); const t = A; A = B; B = t; }
  const worst = (out) => { let m = 0; for (let i = 0; i < out.length; i++) m = Math.max(m, Math.abs(out[i] - A[i])); return m; };
`;

test('GLSL diffusion kernel agrees with the CPU reference', { skip: SKIP }, async () => {
  const browser = await launch();
  try {
    const page = await bench(browser);
    const worst = await page.evaluate(new Function(SCENE + `
      const { gl, quadVAO } = PS.gl.init(document.createElement('canvas'));
      const pp = PS.gl.makePingPong(gl, W, H, 'R32F', ink);
      const ft = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, ft);
      for (const k of ['MIN_FILTER', 'MAG_FILTER']) gl.texParameteri(gl.TEXTURE_2D, gl['TEXTURE_' + k], gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8_SNORM, W, H, 0, gl.RG, gl.BYTE, fibI8);
      const prog = PS.gl.compile(gl, PS.gl.VS, window.PS_SHADER.paper_diffuse_aniso_glsl);
      const u = (n) => gl.getUniformLocation(prog, n);
      gl.useProgram(prog); gl.viewport(0, 0, W, H);
      gl.uniform1i(u('u_conc'), 0); gl.uniform1i(u('u_fibre'), 1); gl.uniform2f(u('u_texel'), 1 / W, 1 / H);
      gl.uniform1f(u('u_d_par'), dPar); gl.uniform1f(u('u_d_per'), dPer); gl.uniform1f(u('u_dt'), dt);
      for (let s = 0; s < STEPS; s++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, pp.writeFBO);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, pp.readTex);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, ft);
        PS.gl.drawFullscreen(gl, quadVAO); pp.swap();
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, pp.readFBO);
      const px = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
      return worst(Float32Array.from({ length: W * H }, (_, i) => px[4 * i]));`));
    assert.ok(worst < 1e-3, `largest difference ${worst}`);
  } finally { await browser.close(); }
});

test('WGSL diffusion kernel agrees with the CPU reference', { skip: SKIP }, async (t) => {
  const browser = await launch({ webgpu: true });
  try {
    const page = await bench(browser);
    const worst = await page.evaluate(new Function(`return (async () => {` + SCENE + `
      const info = await PS.advanced.selectBackend();
      if (info.name !== 'webgpu') return null;
      const d = info.device, G = PS.gpu, pp = G.makePingPong(d, W, H, 'rgba16float');
      const half = new Uint16Array(W * H * 4); for (let i = 0; i < W * H; i++) half[4 * i] = G.toHalf(ink[i]);
      G.writeTexture(d, pp.read.tex, W, H, half, 8);
      const ft = d.createTexture({ size: [W, H], format: 'rg8snorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      G.writeTexture(d, ft, W, H, fibI8, 2);
      const uni = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(uni, 0, new Float32Array([dPar, dPer, dt, 0]));
      const pipe = G.computePipeline(d, G.module(d, window.PS_SHADER.paper_diffuse_aniso), 'main');
      const enc = d.createCommandEncoder();
      for (let s = 0; s < STEPS; s++) {
        const pass = enc.beginComputePass();
        G.dispatch(pass, pipe, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: uni } }, { binding: 1, resource: ft.createView() },
          { binding: 2, resource: pp.read.view }, { binding: 3, resource: pp.write.view } ] }), W, H);
        pass.end(); pp.swap();
      }
      const row = Math.ceil(W * 8 / 256) * 256;
      const buf = d.createBuffer({ size: row * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      enc.copyTextureToBuffer({ texture: pp.read.tex }, { buffer: buf, bytesPerRow: row }, [W, H]);
      d.queue.submit([enc.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const bits = new Uint16Array(buf.getMappedRange()), out = new Float32Array(W * H);
      const num = (b) => { const e = (b >> 10) & 31, f = b & 1023, s = b >> 15 ? -1 : 1; return e ? s * 2 ** (e - 15) * (1 + f / 1024) : s * 2 ** -14 * f / 1024; };
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = num(bits[y * row / 2 + x * 4]);
      return worst(out); })()`));
    if (worst === null) { t.skip('no WebGPU adapter'); return; }
    assert.ok(worst < 4e-3, `largest difference ${worst}`);     // half-float storage
  } finally { await browser.close(); }
});

test('the heat shaders conserve heat and agree with the CPU', { skip: SKIP }, async (t) => {
  const browser = await launch({ webgpu: true });
  try {
    const page = await open(browser, PAGE);
    for (const f of SCRIPTS.concat('shaders/wgsl/heat.wgsl.js', 'shaders/glsl/heat.frag.js')) await page.addScriptTag({ url: pageUrl(f) });
    const r = await page.evaluate(async () => {
      const PS = window.PS, W = 50, H = 30, STEPS = 60, K = 0.24;       // deliberately not a multiple of 8
      const start = new Float32Array(W * H);
      for (let y = 4; y < 12; y++) for (let x = 0; x < 9; x++) start[y * W + x] = 0.8;
      let A = start.slice(), B = new Float32Array(W * H);
      for (let s = 0; s < STEPS; s++) { PS.aniso.step(A, B, new Float32Array(W * H * 2), W, H, K, K, 1); [A, B] = [B, A]; }
      const gap = (o) => o.reduce((m, v, i) => Math.max(m, Math.abs(v - A[i])), 0);
      const total = (o) => o.reduce((a, b) => a + b, 0) / start.reduce((a, b) => a + b, 0);

      const { gl, quadVAO } = PS.gl.init(document.createElement('canvas'));
      const pp = PS.gl.makePingPong(gl, W, H, 'R32F', start), prog = PS.gl.compile(gl, PS.gl.VS, PS_SHADER.heat_glsl);
      gl.useProgram(prog); gl.viewport(0, 0, W, H);
      gl.uniform1f(gl.getUniformLocation(prog, 'u_k'), K);
      for (let s = 0; s < STEPS; s++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, pp.writeFBO); gl.bindTexture(gl.TEXTURE_2D, pp.readTex);
        PS.gl.drawFullscreen(gl, quadVAO); pp.swap();
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, pp.readFBO);
      const px = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
      const glOut = start.map((_, i) => px[4 * i]);
      const out = { gl: gap(glOut), glTotal: total(glOut), gpu: {} };

      const info = await PS.advanced.selectBackend();
      if (info.name === 'webgpu') for (const WG of [1, 8, 16]) {
        const d = info.device, G = PS.gpu, tex = G.makePingPong(d, W, H, 'r32float');
        G.writeTexture(d, tex.read.tex, W, H, start, 4);
        const uni = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        d.queue.writeBuffer(uni, 0, new Float32Array([K, 0, 0, 0]));
        const pipe = G.computePipeline(d, G.module(d, PS_SHADER.heat), 'main', { WG }), enc = d.createCommandEncoder();
        for (let s = 0; s < STEPS; s++) {
          const pass = enc.beginComputePass();
          G.dispatch(pass, pipe, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [
            { binding: 0, resource: { buffer: uni } }, { binding: 1, resource: tex.read.view }, { binding: 2, resource: tex.write.view }] }), W, H, WG);
          pass.end(); tex.swap();
        }
        const buf = d.createBuffer({ size: 256 * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        enc.copyTextureToBuffer({ texture: tex.read.tex }, { buffer: buf, bytesPerRow: 256 }, [W, H]);
        d.queue.submit([enc.finish()]);
        await buf.mapAsync(GPUMapMode.READ);
        const f = new Float32Array(buf.getMappedRange());
        out.gpu[WG] = gap(start.map((_, i) => f[Math.floor(i / W) * 64 + i % W]));
      }
      return out;
    });
    assert.ok(r.gl < 1e-4, `GLSL differs by ${r.gl}`);
    assert.ok(Math.abs(r.glTotal - 1) < 1e-4, `heat kept: ${r.glTotal}`);
    if (Object.keys(r.gpu).length === 0) { t.diagnostic('no WebGPU adapter'); return; }
    for (const wg of Object.keys(r.gpu)) assert.ok(r.gpu[wg] < 1e-4, `WGSL, workgroup ${wg}: ${r.gpu[wg]}`);
  } finally { await browser.close(); }
});

// Headless Chromium does not composite WebGPU canvases, so draw the display
// passes into a texture and look at that instead.
test('WebGPU display passes are the right way up', { skip: SKIP }, async (t) => {
  const browser = await launch({ webgpu: true });
  try {
    const page = await open(browser, PAGE);
    for (const f of SCRIPTS.concat('shaders/wgsl/heat_view.wgsl.js', 'shaders/wgsl/paper_visualize.wgsl.js')) await page.addScriptTag({ url: pageUrl(f) });
    const spots = await page.evaluate(async () => {
      const PS = window.PS, G = PS.gpu, N = 64, info = await PS.advanced.selectBackend();
      if (info.name !== 'webgpu') return null;
      const d = info.device, out = {};
      const field = G.makeStorageTex(d, N, N, 'rgba16float'), fibre = G.makeStorageTex(d, N, N, 'rgba16float');
      const half = new Uint16Array(N * N * 4);           // a spot near the top left
      for (let y = 8; y < 16; y++) for (let x = 20; x < 28; x++) half[4 * (y * N + x)] = G.toHalf(1);
      G.writeTexture(d, field.tex, N, N, half, 8);
      const uni = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const buffer = { buffer: uni }, sampler = d.createSampler();
      for (const [name, bind] of [['heat_view', [field.view, buffer]], ['paper_visualize', [field.view, fibre.view, sampler, buffer]]]) {
        const pipe = G.renderPipeline(d, PS_SHADER[name], 'rgba8unorm').pipeline;
        const target = d.createTexture({ size: [N, N], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
        // Auto layouts drop bindings the shader does not use.
        const entries = bind.map((resource, binding) => ({ binding, resource }));
        const enc = d.createCommandEncoder();
        const rp = enc.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
        rp.setPipeline(pipe); rp.setBindGroup(0, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries })); rp.draw(6); rp.end();
        const buf = d.createBuffer({ size: 256 * N, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        enc.copyTextureToBuffer({ texture: target }, { buffer: buf, bytesPerRow: 256 }, [N, N]);
        d.queue.submit([enc.finish()]);
        await buf.mapAsync(GPUMapMode.READ);
        const px = new Uint8Array(buf.getMappedRange()), paper = px[256 * 60 + 4 * 60 + 2];
        let n = 0, sx = 0, sy = 0;
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (Math.abs(px[256 * y + 4 * x + 2] - paper) > 40) { n++; sx += x; sy += y; }
        out[name] = [n, sx / n, sy / n];
      }
      return out;
    });
    if (spots === null) { t.skip('no WebGPU adapter'); return; }
    for (const [name, [n, x, y]] of Object.entries(spots)) {
      assert.ok(n > 30 && Math.abs(x - 23.5) < 1 && Math.abs(y - 11.5) < 1, `${name}: spot of ${n} px at ${x}, ${y}`);
    }
  } finally { await browser.close(); }
});
