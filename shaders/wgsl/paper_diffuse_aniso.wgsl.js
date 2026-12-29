/* Generated from paper_diffuse_aniso.wgsl by tools/wrap_shaders.js; edit that file instead. */
window.PS_SHADER = window.PS_SHADER || {};
window.PS_SHADER.paper_diffuse_aniso = `// =============================================================================
// shaders/wgsl/paper_diffuse_aniso.wgsl — anisotropic diffusion step.
//
// One compute pass per simulation tick. For each cell:
//   * read its concentration and the local fibre orientation
//   * build the diffusion tensor  D = D_par * (f f^T) + D_per * (I - f f^T)
//   * apply a nine-point stencil weighted by the tensor entries
//   * write the new concentration into the destination ping-pong texture.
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

fn loadC(p : vec2<i32>, dim : vec2<i32>) -> f32 {
  let q = clamp(p, vec2<i32>(0), dim - vec2<i32>(1));
  return textureLoad(srcConc, q, 0).x;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let dim = vec2<i32>(textureDimensions(srcConc));
  let p   = vec2<i32>(gid.xy);
  if (p.x >= dim.x || p.y >= dim.y) { return; }

  let c0 = loadC(p, dim);
  let cE = loadC(p + vec2<i32>( 1,  0), dim);
  let cW = loadC(p + vec2<i32>(-1,  0), dim);
  let cN = loadC(p + vec2<i32>( 0, -1), dim);
  let cS = loadC(p + vec2<i32>( 0,  1), dim);
  // Corners for the mixed-derivative term ∂xy.
  let cNE = loadC(p + vec2<i32>( 1, -1), dim);
  let cNW = loadC(p + vec2<i32>(-1, -1), dim);
  let cSE = loadC(p + vec2<i32>( 1,  1), dim);
  let cSW = loadC(p + vec2<i32>(-1,  1), dim);

  // Fibre direction at this cell. Stored as a unit vector in [-1, 1].
  let f = normalize(textureLoad(fibre, p, 0).xy + vec2<f32>(1e-8, 0.0));

  // Tensor entries:
  //   D = D_par * f f^T + D_per * (I - f f^T)
  let fx = f.x; let fy = f.y;
  let Dxx = u.d_par * fx * fx + u.d_per * (1.0 - fx * fx);
  let Dyy = u.d_par * fy * fy + u.d_per * (1.0 - fy * fy);
  let Dxy = (u.d_par - u.d_per) * fx * fy;

  let dxx = cE - 2.0 * c0 + cW;
  let dyy = cS - 2.0 * c0 + cN;
  // y points down, so (+x, +y) is the SE corner. The opposite sign would
  // mirror the tensor and send ink across the fibres.
  let dxy = (cSE - cSW - cNE + cNW) * 0.25;

  let lap  = Dxx * dxx + Dyy * dyy + 2.0 * Dxy * dxy;
  let cNew = c0 + u.dt * lap;

  textureStore(dstConc, p, vec4<f32>(cNew, 0.0, 0.0, 1.0));
}
`;
