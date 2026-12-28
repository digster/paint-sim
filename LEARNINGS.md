# Learnings

Traps found in this codebase. Read before changing the simulation or a demo.

## Input

- `PS.brush.stroke(buffers, [p, p], …)` deposits **nothing**: a two-point path
  whose segment length is zero is skipped. Use a one-point path (`[p]`) for a
  click.
- `stroke()` restarts its stamp spacing on every call. Calling it once per
  `pointermove` drops any segment shorter than `radius * 0.35`, so slow strokes
  vanish. The leftover distance must persist for the whole stroke.

## WebGL2 / WebGPU

- Sampling `R32F` / `RG32F` with `LINEAR` filtering needs
  `gl.getExtension('OES_texture_float_linear')`. Without it every sample reads
  zero, with **no** GL error and nothing in the console.
- Sim row 0 is the top of the page, but `v_uv.y = 0` is the bottom of the canvas.
  Display passes must flip Y; sim passes must not.
- Two `PS.fps()` trackers fed by the same RAF `dt` always agree. To compare
  backends, time each backend's own work.

## Numerics

- Semi-Lagrangian advection does not conserve mass. In a diverging field, such as
  `edgeMigrate`, it *creates* pigment. Use a flux form when mass must pile up.
- `opts.iters || 30` turns an explicit `0` into 30. Use `!= null` checks for
  numeric options, as the rest of `lib/` does.
- With y pointing down, the mixed derivative is
  `(SE - SW - NE + NW) / 4`. The opposite sign mirrors the diffusion tensor.
- Explicit anisotropic diffusion needs `2 * dt * (D_par + D_per) <= 1`.

## Verification

- "No console errors" does not mean a demo works: the blank GPU canvas and the
  dead click both logged nothing. Assert on pixels or field sums.
- Do not benchmark `lib/` inside a Node `vm` context. Global lookups such as
  `Math.*` are intercepted there and timings come out many times too slow. Use
  `vm.runInThisContext` or a real browser.
