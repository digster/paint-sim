# Learnings

Traps found in this codebase. Read before changing the simulation or a demo.

## Input

- For pointer input use `PS.brush.createStroke()` with `PS.pointer.attach()`.
  Calling `stroke()` once per `pointermove` restarts the stamp spacing each time,
  so segments shorter than `radius * 0.35` leave nothing and slow strokes vanish.
- `PS.raf` loops sleep. Return `true` while something still moves, and call
  `loop.wake()` when state changes without an event inside `.demo`.

## WebGL2 / WebGPU

- Sampling `R32F` / `RG32F` with `LINEAR` filtering needs
  `gl.getExtension('OES_texture_float_linear')`. Without it every sample reads
  zero, with **no** GL error and nothing in the console. `PS.gl.createTex` handles
  this and falls back to half floats; raw `texImage2D` calls do not.
- Sim row 0 is the top of the page, but `v_uv.y = 0` is the bottom of the canvas.
  Display passes must flip Y (`PS.gl.VS_DISPLAY`); sim passes must not.
- `selectBackend()` caches a promise. Caching the result instead lets two callers
  open two devices before the first answer arrives.
- Canvas fonts cannot resolve CSS variables: `ctx.font = '12px var(--x)'` is
  silently ignored.
- Two `PS.fps()` trackers fed by the same RAF `dt` always agree. To compare
  backends, time each backend's own work.

## Numerics

- Semi-Lagrangian advection does not conserve mass. In a diverging field, such as
  `edgeMigrate`, it *creates* pigment. Use `PS.grid.transport`, or move mass wall
  by wall, whenever the total matters.
- Keep a varying diffusion tensor inside the divergence, `div(D grad c)`. Pulling
  it out (`D : grad grad c`) gained 27% ink in 400 steps on curved fibres, and a
  test with straight fibres does not notice.
- A Poisson equation with closed walls only has a solution if its right-hand side
  sums to zero **in every connected region**. Two puddles need two balances;
  otherwise the result is checkerboard noise.
- `opts.iters || 30` turns an explicit `0` into 30. Use `!= null` checks for
  numeric options, as the rest of `lib/` does.
- With y pointing down, the mixed derivative is
  `(SE - SW - NE + NW) / 4`. The opposite sign mirrors the diffusion tensor.
- Explicit anisotropic diffusion needs `2 * dt * (D_par + D_per) <= 1`.
- `coth` via `exp` overflows to NaN for thick paint. Use `tanh` or an early exit,
  and clamp its argument in GLSL.

## Colour

- "Convert to CMY, average, convert back" is the additive average in disguise.
  Subtractive mixing multiplies.
- Tone curves are for scenes brighter than the screen. Paint is a reflectance in
  0..1; an unnormalised Reinhard turns white paper grey.
- Mixes that differ between the RGB and spectral models only mean something if
  both palettes agree on the pure pigments. Both come from
  `tools/build_pigments.js`.

## Verification

- "No console errors" does not mean a demo works: the blank GPU canvas and the
  dead click both logged nothing. Assert on pixels or field sums, and look at a
  screenshot: the tests passed while a demo's own HUD reported a 67% error.
- Two independent methods for the same thing are worth having. Lattice-Boltzmann
  exposed a bug in the stencil that its own tests had missed.
- Headless WebGPU needs all flags in `tests/helpers/browser.js`. With fewer the
  device is lost as soon as a canvas is presented.
- Do not benchmark `lib/` inside a Node `vm` context. Global lookups such as
  `Math.*` are intercepted there and timings come out many times too slow. Use
  `vm.runInThisContext` or a real browser.
