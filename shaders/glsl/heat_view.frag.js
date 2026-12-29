/* Generated from heat_view.frag by tools/wrap_shaders.js; edit that file instead. */
window.PS_SHADER = window.PS_SHADER || {};
window.PS_SHADER.heat_view_glsl = `#version 300 es
// =============================================================================
// shaders/glsl/heat_view.frag — WebGL2 twin of heat_view.wgsl.
// =============================================================================
precision highp float;
precision highp sampler2D;

uniform sampler2D u_heat;
in  vec2 v_uv;
out vec4 o;

void main() {
  vec2 size = vec2(textureSize(u_heat, 0));
  ivec2 p = ivec2(min(v_uv * size, size - 1.0));
  float t = clamp(texelFetch(u_heat, p, 0).r, 0.0, 1.0);
  vec3 c = mix(vec3(0.97, 0.95, 0.90), vec3(0.80, 0.28, 0.12), smoothstep(0.0, 0.6, t));
  c = mix(c, vec3(1.0, 0.86, 0.35), smoothstep(0.6, 1.0, t));
  o = vec4(c, 1.0);
}
`;
