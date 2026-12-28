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
