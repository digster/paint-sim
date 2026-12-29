/* Generated from heat.wgsl by tools/wrap_shaders.js; edit that file instead. */
window.PS_SHADER = window.PS_SHADER || {};
window.PS_SHADER.heat = `// =============================================================================
// shaders/wgsl/heat.wgsl — heat diffusion, the smallest useful compute shader.
//
// Every thread owns one cell: read it and its four neighbours, write one value.
// WG is a pipeline constant, so the host can rebuild the same shader with a
// different workgroup size without editing the text.
// =============================================================================
override WG : u32 = 8u;

struct Params {
  k      : f32,          // diffusion rate * dt, stable up to 0.25
  radius : f32,          // heater radius in cells, 0 = off
  at     : vec2<f32>,    // heater position
};

@group(0) @binding(0) var<uniform> u   : Params;
@group(0) @binding(1) var          src : texture_2d<f32>;
@group(0) @binding(2) var          dst : texture_storage_2d<r32float, write>;

@compute @workgroup_size(WG, WG)
fn main(@builtin(global_invocation_id) id : vec3<u32>) {
  let size = vec2<i32>(textureDimensions(src));
  let p = vec2<i32>(id.xy);
  // The grid rarely divides evenly into workgroups; surplus threads stop here.
  if (p.x >= size.x || p.y >= size.y) { return; }

  // Clamped coordinates mean "my neighbour outside is me": no heat gets out.
  let c = textureLoad(src, p, 0).x;
  let e = textureLoad(src, vec2<i32>(min(p.x + 1, size.x - 1), p.y), 0).x;
  let w = textureLoad(src, vec2<i32>(max(p.x - 1, 0), p.y), 0).x;
  let s = textureLoad(src, vec2<i32>(p.x, min(p.y + 1, size.y - 1)), 0).x;
  let n = textureLoad(src, vec2<i32>(p.x, max(p.y - 1, 0)), 0).x;

  var t = c + u.k * (e + w + s + n - 4.0 * c);
  if (u.radius > 0.0 && distance(vec2<f32>(p), u.at) < u.radius) { t = 1.0; }
  textureStore(dst, p, vec4<f32>(t, 0.0, 0.0, 1.0));
}
`;
