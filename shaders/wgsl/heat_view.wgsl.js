/* Generated from heat_view.wgsl by tools/wrap_shaders.js; edit that file instead. */
window.PS_SHADER = window.PS_SHADER || {};
window.PS_SHADER.heat_view = `// =============================================================================
// shaders/wgsl/heat_view.wgsl — temperature to colour, for the canvas.
//
// Can tint alternate workgroups so their size becomes visible.
// =============================================================================
struct View { tile : f32, _a : f32, _b : f32, _c : f32 };   // workgroup size, 0 = hide

@group(0) @binding(0) var          heat : texture_2d<f32>;
@group(0) @binding(1) var<uniform> v    : View;

@fragment
fn main(@location(0) uv : vec2<f32>) -> @location(0) vec4<f32> {
  let size = vec2<f32>(textureDimensions(heat));
  let p = vec2<i32>(min(uv * size, size - 1.0));
  let t = clamp(textureLoad(heat, p, 0).x, 0.0, 1.0);
  var c = mix(vec3<f32>(0.97, 0.95, 0.90), vec3<f32>(0.80, 0.28, 0.12), smoothstep(0.0, 0.6, t));
  c = mix(c, vec3<f32>(1.0, 0.86, 0.35), smoothstep(0.6, 1.0, t));
  if (v.tile > 0.0) {
    let g = floor(vec2<f32>(p) / v.tile);
    if ((g.x + g.y) % 2.0 > 0.5) { c *= 0.88; }
  }
  return vec4<f32>(c, 1.0);
}
`;
