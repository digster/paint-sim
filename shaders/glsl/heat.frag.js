/* Generated from heat.frag by tools/wrap_shaders.js; edit that file instead. */
window.PS_SHADER = window.PS_SHADER || {};
window.PS_SHADER.heat_glsl = `#version 300 es
// =============================================================================
// shaders/glsl/heat.frag — WebGL2 twin of heat.wgsl: one fragment per cell.
// =============================================================================
precision highp float;
precision highp sampler2D;

uniform sampler2D u_src;
uniform float u_k;             // diffusion rate * dt, stable up to 0.25
uniform float u_radius;        // heater radius in cells, 0 = off
uniform vec2  u_at;

out vec4 o;

void main() {
  ivec2 size = textureSize(u_src, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  float c = texelFetch(u_src, p, 0).r;
  float e = texelFetch(u_src, ivec2(min(p.x + 1, size.x - 1), p.y), 0).r;
  float w = texelFetch(u_src, ivec2(max(p.x - 1, 0), p.y), 0).r;
  float s = texelFetch(u_src, ivec2(p.x, min(p.y + 1, size.y - 1)), 0).r;
  float n = texelFetch(u_src, ivec2(p.x, max(p.y - 1, 0)), 0).r;

  float t = c + u_k * (e + w + s + n - 4.0 * c);
  if (u_radius > 0.0 && distance(vec2(p), u_at) < u_radius) t = 1.0;
  o = vec4(t, 0.0, 0.0, 1.0);
}
`;
