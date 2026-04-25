// =============================================================================
// shaders/glsl/paper_visualize.frag — WebGL2 output pass.
//
// Mirrors paper_visualize.wgsl. Samples the concentration ping-pong texture
// and (optionally) overlays sparse fibre arrows.
// =============================================================================
#version 300 es
precision highp float;

uniform sampler2D u_conc;
uniform sampler2D u_fibre;
uniform float     u_show_fibres;

in  vec2 v_uv;
out vec4 o;

void main() {
  vec2 uv = v_uv;
  float c = clamp(texture(u_conc, uv).r, 0.0, 1.0);

  vec3 paper = vec3(0.984, 0.972, 0.941);
  vec3 ink   = vec3(0.07,  0.10,  0.18);
  vec3 col   = mix(paper, ink, c);

  if (u_show_fibres > 0.5) {
    vec2 cell  = floor(uv * 32.0);
    vec2 local = fract(uv * 32.0) - vec2(0.5);
    vec2 f     = texture(u_fibre, (cell + 0.5) / 32.0).rg;
    vec2 perp  = vec2(-f.y, f.x);
    float across = abs(dot(local, perp));
    if (across < 0.05 && length(local) < 0.4) {
      col = mix(col, vec3(0.30, 0.34, 0.42), 0.45);
    }
  }
  o = vec4(col, 1.0);
}
