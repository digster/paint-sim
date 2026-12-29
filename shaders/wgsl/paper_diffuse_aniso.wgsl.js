/* Generated from paper_diffuse_aniso.wgsl by tools/wrap_shaders.js; edit that file instead. */
window.PS_SHADER = window.PS_SHADER || {};
window.PS_SHADER.paper_diffuse_aniso = `// =============================================================================
// shaders/wgsl/paper_diffuse_aniso.wgsl — anisotropic diffusion step.
//
// One compute pass per simulation tick. For each cell:
//   * build the diffusion tensor  D = D_per * I + (D_par - D_per) * f f^T
//   * work out the flow of ink through each of its four walls
//   * add up what came in and what went out
//
// D sits inside the divergence, d/dt c = div(D grad c). Weighting one stencil
// by the cell's own D would be shorter, but it creates ink wherever the fibres
// curve. Here both sides of a wall compute the same flow, so nothing is lost.
//
// Storage layout:
//   srcConc  rgba16float, .x  = concentration
//   dstConc  rgba16float, .x  = next-step concentration
//   fibre    rg8snorm,    .xy = local fibre direction (unit vector, signed)
//
// Boundary: clamp-to-edge (no flux). Cheap and visually correct for an
// in-bounds blob; once the blob hits the wall the chapter prose explains
// why a real impl would use a paper-mask texture instead.
// =============================================================================

struct Uniforms {
  d_par : f32,   // diffusion rate along fibre direction
  d_per : f32,   // diffusion rate perpendicular to fibre
  dt    : f32,
  _pad  : f32,
};

@group(0) @binding(0) var<uniform>             u       : Uniforms;
@group(0) @binding(1) var                      fibre   : texture_2d<f32>;
@group(0) @binding(2) var                      srcConc : texture_2d<f32>;
@group(0) @binding(3) var                      dstConc : texture_storage_2d<rgba16float, write>;

fn inside(p : vec2<i32>) -> vec2<i32> {
  return clamp(p, vec2<i32>(0), vec2<i32>(textureDimensions(srcConc)) - 1);
}
fn conc(p : vec2<i32>) -> f32 { return textureLoad(srcConc, inside(p), 0).x; }

// Upper triangle of D: (xx, yy, xy).
fn tensor(p : vec2<i32>) -> vec3<f32> {
  let f = normalize(textureLoad(fibre, p, 0).xy + vec2<f32>(1e-8, 0.0));
  let extra = u.d_par - u.d_per;
  return vec3<f32>(u.d_per + extra * f.x * f.x, u.d_per + extra * f.y * f.y, extra * f.x * f.y);
}

// Flow from q into p, where q is the next cell in direction +x or +y. \`side\`
// points along the wall between them. Zero at the page edge.
fn flow(p : vec2<i32>, dir : vec2<i32>) -> f32 {
  let q = p + dir;
  if (any(p < vec2<i32>(0)) || any(q != inside(q))) { return 0.0; }
  let side = dir.yx;
  let D = 0.5 * (tensor(p) + tensor(q));
  let across = conc(q) - conc(p);
  let along = 0.25 * (conc(p + side) + conc(q + side) - conc(p - side) - conc(q - side));
  return select(D.y, D.x, dir.x == 1) * across + D.z * along;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let p = vec2<i32>(gid.xy);
  if (any(p != inside(p))) { return; }
  let ex = vec2<i32>(1, 0);
  let ey = vec2<i32>(0, 1);
  let gain = flow(p, ex) - flow(p - ex, ex) + flow(p, ey) - flow(p - ey, ey);
  textureStore(dstConc, p, vec4<f32>(conc(p) + u.dt * gain, 0.0, 0.0, 1.0));
}
`;
