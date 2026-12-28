// =============================================================================
// shaders/glsl/paper_diffuse_aniso.frag — WebGL2 fallback for the WGSL
// kernel of the same name. One fragment per cell; ping-pong via FBOs.
//
// The "compute" is just a fragment shader writing to an R32F texture bound
// to a framebuffer — the classic pre-WebGPU pattern. The math is identical
// to paper_diffuse_aniso.wgsl.
// =============================================================================
#version 300 es
precision highp float;

uniform sampler2D u_conc;     // R32F ping-pong source
uniform sampler2D u_fibre;    // RG8_SNORM static orientation
uniform vec2  u_texel;        // 1.0 / vec2(W, H)
uniform float u_d_par;
uniform float u_d_per;
uniform float u_dt;

in  vec2 v_uv;
out vec4 o;

float loadC(vec2 uv) {
  return texture(u_conc, clamp(uv, u_texel * 0.5, 1.0 - u_texel * 0.5)).r;
}

void main() {
  float c0  = loadC(v_uv);
  float cE  = loadC(v_uv + vec2( u_texel.x,         0.0));
  float cW  = loadC(v_uv + vec2(-u_texel.x,         0.0));
  float cN  = loadC(v_uv + vec2(       0.0, -u_texel.y));
  float cS  = loadC(v_uv + vec2(       0.0,  u_texel.y));
  float cNE = loadC(v_uv + vec2( u_texel.x, -u_texel.y));
  float cNW = loadC(v_uv + vec2(-u_texel.x, -u_texel.y));
  float cSE = loadC(v_uv + vec2( u_texel.x,  u_texel.y));
  float cSW = loadC(v_uv + vec2(-u_texel.x,  u_texel.y));

  vec2 f = normalize(texture(u_fibre, v_uv).rg + vec2(1e-8, 0.0));

  float fx = f.x; float fy = f.y;
  float Dxx = u_d_par * fx * fx + u_d_per * (1.0 - fx * fx);
  float Dyy = u_d_par * fy * fy + u_d_per * (1.0 - fy * fy);
  float Dxy = (u_d_par - u_d_per) * fx * fy;

  float dxx = cE - 2.0 * c0 + cW;
  float dyy = cS - 2.0 * c0 + cN;
  // y points down, so (+x, +y) is the SE corner. The opposite sign would
  // mirror the tensor and send ink across the fibres.
  float dxy = (cSE - cSW - cNE + cNW) * 0.25;

  float lap  = Dxx * dxx + Dyy * dyy + 2.0 * Dxy * dxy;
  o = vec4(c0 + u_dt * lap, 0.0, 0.0, 1.0);
}
