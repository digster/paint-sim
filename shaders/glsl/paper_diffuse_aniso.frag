// =============================================================================
// shaders/glsl/paper_diffuse_aniso.frag — WebGL2 fallback for the WGSL kernel
// of the same name. One fragment per cell; ping-pong via FBOs. See the WGSL
// version for why the flow is computed wall by wall.
// =============================================================================
#version 300 es
precision highp float;
precision highp sampler2D;

uniform sampler2D u_conc;     // R32F ping-pong source
uniform sampler2D u_fibre;    // RG8_SNORM static orientation
uniform float u_d_par;
uniform float u_d_per;
uniform float u_dt;

out vec4 o;

ivec2 inside(ivec2 p) { return clamp(p, ivec2(0), textureSize(u_conc, 0) - 1); }
float conc(ivec2 p) { return texelFetch(u_conc, inside(p), 0).r; }

// Upper triangle of D: (xx, yy, xy).
vec3 tensor(ivec2 p) {
  vec2 f = normalize(texelFetch(u_fibre, p, 0).rg + vec2(1e-8, 0.0));
  float extra = u_d_par - u_d_per;
  return vec3(u_d_per + extra * f.x * f.x, u_d_per + extra * f.y * f.y, extra * f.x * f.y);
}

// Flow from q into p, where q is the next cell in direction +x or +y.
float flow(ivec2 p, ivec2 dir) {
  ivec2 q = p + dir;
  if (any(lessThan(p, ivec2(0))) || q != inside(q)) return 0.0;
  ivec2 side = dir.yx;
  vec3 D = 0.5 * (tensor(p) + tensor(q));
  float across = conc(q) - conc(p);
  float along = 0.25 * (conc(p + side) + conc(q + side) - conc(p - side) - conc(q - side));
  return (dir.x == 1 ? D.x : D.y) * across + D.z * along;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), ex = ivec2(1, 0), ey = ivec2(0, 1);
  float gain = flow(p, ex) - flow(p - ex, ex) + flow(p, ey) - flow(p - ey, ey);
  o = vec4(conc(p) + u_dt * gain, 0.0, 0.0, 1.0);
}
