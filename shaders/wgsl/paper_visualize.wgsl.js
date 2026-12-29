/* Generated from paper_visualize.wgsl by tools/wrap_shaders.js; edit that file instead. */
window.PS_SHADER = window.PS_SHADER || {};
window.PS_SHADER.paper_visualize = `// =============================================================================
// shaders/wgsl/paper_visualize.wgsl — fragment shader for the output pass.
//
// Samples the concentration and (optionally) overlays a sparse fibre arrow
// pattern. Used by the render pipeline that draws into the swap chain.
// =============================================================================

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0)       uv  : vec2<f32>,
};

struct Uniforms {
  show_fibres : f32,
  _p1 : f32, _p2 : f32, _p3 : f32,
};

@group(0) @binding(0) var          conc   : texture_2d<f32>;
@group(0) @binding(1) var          fibre  : texture_2d<f32>;
@group(0) @binding(2) var          samp   : sampler;
@group(0) @binding(3) var<uniform> u      : Uniforms;

@fragment
fn main(in : VSOut) -> @location(0) vec4<f32> {
  let uv = in.uv;
  let c  = clamp(textureSample(conc, samp, uv).x, 0.0, 1.0);

  let paper = vec3<f32>(0.984, 0.972, 0.941);
  let ink   = vec3<f32>(0.07,  0.10,  0.18);
  var col   = mix(paper, ink, c);

  if (u.show_fibres > 0.5) {
    let cell  = floor(uv * 32.0);
    let local = fract(uv * 32.0) - vec2<f32>(0.5);
    let f     = textureSample(fibre, samp, (cell + 0.5) / 32.0).xy;
    let perp  = vec2<f32>(-f.y, f.x);
    let across = abs(dot(local, perp));
    if (across < 0.05 && length(local) < 0.4) {
      col = mix(col, vec3<f32>(0.30, 0.34, 0.42), 0.45);
    }
  }
  return vec4<f32>(col, 1.0);
}
`;
