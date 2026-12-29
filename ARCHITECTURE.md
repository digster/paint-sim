# Architecture

This document describes the "big picture" of paint-sim: how the modules fit
together, what flows where, and why some unusual conventions exist.

## The `file://` constraint

Everything else follows from this single rule: **the project must run by
double-clicking an HTML file, with no server, ever**. That removes a lot of
default browser tooling:

| Forbidden | Why | What we use instead |
|---|---|---|
| ES modules (`import` / `export`) | Blocked under `file://` (CORS) | Classic `<script src>` with globals on `window.PS` |
| `fetch()` of local files | Blocked under `file://` | `.json.js` files that assign to `window.PS_*` |
| Loading shaders from `.wgsl` / `.frag` | Same `fetch` block | Each shader has a `.js` sibling that assigns its source string to `window.PS_SHADER.<name>` |
| `<img src="paper.png">` + `getImageData` | Canvas is tainted under `file://` | Procedural paper generation; embed any required textures as base64 `data:` URLs in a `.json.js` |
| Bundlers, transpilers, npm | None present | Plain JS, plain HTML, plain CSS |

This shapes the directory layout, the lib API style, and the shader-loading
strategy. It is also why every script runs in the global scope — there is no
module boundary to lean on.

## Two parallel tracks

```
                        +-------------------------+
                        |       index.html        |
                        +-------------------------+
                          |                     |
         +----------------+                     +----------------+
         |                                                       |
+--------v--------+                                    +---------v--------+
| chapters/       |                                    | advanced/        |
| Foundational    |                                    | Realistic        |
| Canvas 2D       |                                    | CPU references,  |
| (with WebGL2    |                                    | WebGL2, WebGPU   |
|  port at ch.11) |                                    | where it pays    |
+--------+--------+                                    +---------+--------+
         |                                                       |
         |                +-----------------+                    |
         +--------------->|  shared lib/    |<-------------------+
                          |  (color, paper, |
                          |   brush, etc.)  |
                          +-----------------+
```

Both tracks share `lib/` (color math, paper, brush, controls, source-view,
sidebar). The advanced track adds `lib/advanced/` and the `shaders/` directory.

## Module map (foundational `lib/`)

Each file documents its public surface in its header comment; this table is only
for orientation.

| Module | Role | Depends on |
|---|---|---|
| `core.js` | `PS.clamp`, `rng`, `fps`, and `PS.raf`, the render loop that sleeps | — |
| `color.js` | sRGB ↔ linear, hex, additive and multiplicative mixing | `core` |
| `km.js` | Kubelka-Munk in its readable form | `color` |
| `pigments.js` | Palette: K, S per RGB channel, density, granulation (generated) | `km` |
| `grid.js` | Fields; bilinear sampling; **`transport`**, the conservative advection | `core` |
| `paper.js` | Procedural height and absorbency | `grid` |
| `brush.js` | `stamp`, and `createStroke` for live strokes | `grid` |
| `pointer.js` | Pointer events → sim coordinates, one stroke at a time | `core` |
| `capillary.js` | Water creeping through paper, evaporation | `grid` |
| `fluid.js` | Explicit shallow-water solver | `grid` |
| `pigment_layer.js` | `advect`, `settle`, `lift`, `edgeMigrate` | `grid` |
| `render.js` | Fields → picture: mixes the pigments of a cell, then K-M | `color`, `grid` |
| `controls.js` | Labelled sliders, menus, swatches, collapsible sections | `core` |
| `source_view.js`, `sidebar.js` | Page furniture | `core` |
| `paint_ui.js` | Undo history, brush outline, shortcuts (both paint apps) | `grid` |
| `png16.js` | 16-bit PNG writer, download helper | `core` |
| `gl/gl_core.js` | WebGL2 context, programs, ping-pong textures | `core` |
| `gl/gl_fluid.js` | The whole simulation as fragment shaders | `gl_core` |
| `gl/gl_km.js` | One-pigment K-M picture from those textures | `gl_core`, `render` |

Every page declares its dependencies as `<script src>` tags in `<head>`. Order
matters: `core.js` first, then dependencies before dependents. A module asserts
at load time that what it needs is there.

## Module map (advanced `lib/advanced/`)

| Module | Role | Used by |
|---|---|---|
| `caps.js` | Finds the best backend, shares one GPU device, banners | all |
| `gpu_core.js` | WebGPU helpers | 01, 08 |
| `spectral.js` | sRGB ↔ 31 bands ↔ XYZ; Jakob-Hanika solver | 02, 03, 09, 11, 12 |
| `spectral_km.js` | 31-band K-M, readable form | 03, 09, 11 |
| `spectral_render.js` | 31-band picture of a painting: WebGL2, CPU, 16-bit export | 12 |
| `tonemap.js`, `light.js` | Tone curves, white points; lamps and daylight as spectra | 11, 12 |
| `stam.js` | Stable Fluids with Jacobi or red-black SOR, free surface | 04, 12 |
| `sph.js` | Particle droplets | 06 |
| `lbm.js` | Lattice-Boltzmann diffusion | 07 |
| `aniso.js` | Fibre-aligned diffusion, CPU twin of the shaders | 01, 07, 08 |
| `glaze.js` | Ordered layers per cell | 09 |
| `coffee_ring.js` | Evaporation-driven flow in a pinned puddle | 10 |

**CPU code is the reference.** Whatever exists in more than one version (GLSL,
WGSL, the 16-bit exporter) is compared with the CPU version by a test, cell by
cell or pixel by pixel. Change the CPU version first.

## Simulation pipeline (per frame)

The same order everywhere: `chapters/10`, `chapters/12`, both sides of
`chapters/11`, and `advanced/12`, which swaps in `stam.step` and
`spectralRender`.

```
 brush stroke            adds water, and pigment into `suspended`
      |                  (between frames, from pointer events)
      v
 capillary.step          water spreads through the fibres; dry paper resists
      v
 fluid.step              gravity + surface slope -> velocity -> moves water
      v
 pigmentLayer.advect     pigment rides along
 pigmentLayer.edgeMigrate   ... and drifts to the drying edge
 pigmentLayer.lift       water loosens deposited pigment
 pigmentLayer.settle     suspended -> deposited, preferring paper valleys
      v
 capillary.evaporate     the only step that removes water
      v
 render.composite        pigments of a cell are mixed (K, S by mass),
                         one K-M layer over the paper, sRGB
```

### Conservation is a design rule

Water and pigment are masses. Every step moves them through cell walls (flux
form), so totals are exact and the tests check them. Semi-Lagrangian sampling is
only used for velocity. If you add a transport step, write it as "take from one
cell, give to its neighbour".

### Two ways to combine pigments

- **Stirred** (`render.js`, `spectral_render.js`): pigments that share a cell are
  mixed into one layer. Independent of order; what the paint apps use.
- **Glazed** (`glaze.js`): an ordered stack per cell, each layer over the one
  below. Needs to know when a wash has dried.

## Source-view pattern

Each chapter's "demo" code lives ONCE inside an inert script:

```html
<script type="text/plain" class="demo-source" id="demo-1">
  // Live demo code goes here.
  // It executes via new Function('ctx', source)(ctx), with
  // ctx = { canvas, controlsEl, PS }.
  ctx.PS.controls.slider(ctx.controlsEl, { label: 'water', min: 0, max: 1, value: 0.5 });
</script>
```

`lib/source_view.js` reads its `textContent`, syntax-highlights into a
`<pre><code>` panel, and executes via `new Function('ctx', text)(ctx)`. This
way:

- The displayed source and the executing source can never drift.
- No `fetch` is needed (works under `file://`).
- A demo that starts asynchronously returns its promise, so that late errors
  show up in the panel header as well.
- A future "live edit textarea" is one line away — replace the `<pre>` with a
  `<textarea>` and re-evaluate on input.

## Sidebar pattern

`lib/sidebar.js` holds the chapter manifest and an `inject(currentId)`
function that fills the empty `<aside id="sidebar"></aside>` of every page. It
finds the project root from its own script URL, so links work from any depth and
whatever the project folder is called.

## Render loops sleep

`PS.raf(step, canvas)` stops calling `step` when it returns `false` ("nothing
will change by itself") or while the canvas is off screen. Touching the demo
wakes it. Two consequences:

- A loop's return value matters. Return `true` while anything is still wet.
- A sleeping WebGL canvas reads back empty. Tests wake a demo before looking.

## Performance

| Demo | Sim grid | Where the time goes |
|---|---|---|
| Foundational 05–10 | 256 × 192 | CPU, a few ms per frame |
| Foundational 12 | 320 × 240 | CPU: ~4 ms flow, ~4 ms per active pigment, ~7–9 ms picture |
| Foundational 11, advanced 05 | up to 1024 × 768 | GPU, no readback |
| Advanced 12 | 224 × 168 | CPU flow; 31-band picture on the GPU |

(CPU times measured on a 4-core cloud container; compare them with each other,
not with your machine.)

Buffers are allocated up front and reused. Nothing in a per-cell loop may
allocate. Timing a GPU needs a wait: see `sim.finish()` and advanced chapter 01.

## Cross-track invariants

1. `lib/pigments.js` (per-RGB K, S) and `assets/spectral_pigments.json.js`
   (31-band K, S) are generated from the same reflectance curves in
   `tools/build_pigments.js`, in the same order. A pure pigment looks the same in
   both, so a mix that differs is the model's doing.
2. Both tracks honour the same paper field semantics: `height` ∈ [0, 1] (0 =
   valley, 1 = peak), `absorbency` ∈ [0, 1]. Row 0 of every field is the TOP of
   the page. Only the pass that draws to the screen flips Y
   (`PS.gl.VS_DISPLAY`, `PS.gpu.fullscreenVS`).
3. Brush coordinates are in sim cells, whatever the canvas size.
   `lib/pointer.js` does the conversion.
4. Pigment mass times `PS.render.THICKNESS` is the K-M thickness, on the CPU and
   in both shaders.

## Adding a new chapter

1. Copy the closest existing chapter HTML as a template.
2. Add an entry to `PS.sidebar.CHAPTERS` in `lib/sidebar.js`.
3. Drop your demo code into a `<script type="text/plain">` block. Give the canvas
   an `aria-label`.
4. New shaders go into `shaders/`, then run `node tools/wrap_shaders.js`.
5. Put physics into `lib/` and test it there. The browser tests pick up the page
   by themselves.

## Tests

`tests/` uses Node's built-in runner and has no dependencies.

- `tests/*.test.js` load the classic scripts into Node (`helpers/load.js`) and
  check physics and colour: conserved totals, known solutions, limits.
- `tests/browser/*.test.js` open the real pages over `file://` with Playwright
  and compare **pixels**. "No console errors" proves nothing here: a dead click
  and a blank GPU canvas are both silent.

Playwright is optional; without it the browser tests skip. Software WebGPU needs
the exact flags in `helpers/browser.js`, and even then a WebGPU canvas cannot be
screenshotted, so those display passes are rendered into a texture and read back.

## What's intentionally absent

- **No package.json, bundler or runtime dependency.** The tools and tests are
  plain Node scripts.
- **No animations library.** RAF + plain math, on purpose, so it's
  inspectable.
- **No syntax-highlighter dependency.** A small tokenizer lives in
  `lib/source_view.js`. It is intentionally limited.
- **No multi-pigment GPU simulation.** `gl_fluid.js` moves one pigment. The
  advanced app keeps its simulation on the CPU and only colours on the GPU.
