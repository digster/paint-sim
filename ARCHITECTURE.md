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
| Canvas 2D       |                                    | WebGPU + WebGL2  |
| (with WebGL2    |                                    | (compute, spec-  |
|  port at ch.11) |                                    |  tral, Stam fluid)|
+--------+--------+                                    +---------+--------+
         |                                                       |
         |                +-----------------+                    |
         +--------------->|  shared lib/    |<-------------------+
                          |  (color, paper, |
                          |   brush, etc.)  |
                          +-----------------+
```

Both tracks share `lib/` (color math, paper, brush, controls, source-view,
sidebar). The advanced track adds `lib/advanced/` (caps detection, spectral,
Stam, SPH, LBM CPU references) and the `shaders/` directory.

## Module map (foundational `lib/`)

| Module | Globals it exposes | Depends on |
|---|---|---|
| `core.js` | `window.PS = { clamp, lerp, smoothstep, rng, raf }` | — |
| `color.js` | `PS.color = { srgbToLinear, linearToSrgb, hexToRgb, rgbToHex, hsvToRgb }` | `core` |
| `km.js` | `PS.km = { reflectance, mix, compositeOver }` | `core`, `color` |
| `pigments.js` | `PS.pigments = { LIST }` | `km` |
| `grid.js` | `PS.grid = { create, clone, swap, sampleBilinear, writeTo }` | `core` |
| `paper.js` | `PS.paper = { generate }` | `core`, `grid` |
| `brush.js` | `PS.brush = { stamp, stroke }` | `core`, `grid` |
| `render.js` | `PS.render = { composite }` | `color`, `km`, `grid` |
| `pigment_layer.js` | `PS.pigmentLayer = { advect, deposit, lift, settle, edgeMigrate }` | `grid` |
| `capillary.js` | `PS.capillary = { step }` | `grid` |
| `fluid.js` | `PS.fluid = { create, step }` | `grid` |
| `controls.js` | `PS.controls = { slider, color, toggle, select, button }` | — |
| `source_view.js` | `PS.sourceView = { mount }` | — |
| `sidebar.js` | `PS.sidebar = { inject, CHAPTERS }` | — |
| `gl/gl_core.js` | `PS.gl = { ctx, compile, program, fbo, pingPong }` | `core` |
| `gl/gl_fluid.js`, `gl/gl_km.js` | `PS.gl.fluid`, `PS.gl.km` | `gl_core` |

Every chapter HTML page declares its dependencies as a sequence of
`<script src="../lib/foo.js"></script>` tags in `<head>`. Order matters
because there are no module imports — the simplest way is to load `core.js`
first and then everything else in alphabetical order.

## Module map (advanced `lib/advanced/`)

| Module | Purpose |
|---|---|
| `caps.js` | Detect WebGPU vs WebGL2, expose `PS.advanced.backend` and `selectBackend()` |
| `spectral.js` | sRGB ↔ 31-band reflectance (Jakob & Hanika 2019), CIE 1931 conversion |
| `spectral_km.js` | Spectral Kubelka-Munk mix, layer composite |
| `stam.js` | CPU reference for Stam Stable Fluids (advection / Jacobi pressure projection) |
| `sph.js` | CPU reference for SPH free-surface water |
| `lbm.js` | CPU reference for D2Q9 lattice-Boltzmann diffusion |

The CPU references in `lib/advanced/` are slow but readable — they exist as
*correctness oracles* for the GPU implementations. Every advanced chapter
that has both supports a "GPU / CPU" toggle and an image-diff readout.

## Simulation pipeline (foundational, per frame)

```
                 brush.stroke(path, params)
                         |
                         v
            +----------------------------+
            |  pigment_layer.deposit()   |  <-- adds pigment + water at cursor
            |  capillary.step()          |  <-- diffuses wetness in paper
            +----------------------------+
                         |
                         v
            +----------------------------+
            |  fluid.step()              |  <-- shallow-water flow:
            |    - water height          |       advect, viscosity,
            |    - velocity (u,v)        |       evaporation
            |    - boundary mask         |
            +----------------------------+
                         |
                         v
            +----------------------------+
            |  pigment_layer.advect()    |  <-- carry pigment with the flow
            |  pigment_layer.edgeMig.()  |  <-- migrate to drying edges
            |  pigment_layer.settle()    |  <-- granulation into paper valleys
            +----------------------------+
                         |
                         v
            +----------------------------+
            |  render.composite()        |  <-- per-pixel KM:
            |     paper + pigment layers |       reflectance + over-composite
            +----------------------------+
                         |
                         v
                  ImageData -> canvas
```

## Simulation pipeline (advanced, per frame on WebGPU)

```
   pointer events -> brush stamp pass (compute)
                 |
                 v
   capillary diffusion (compute, LBM or Jacobi)
                 |
                 v
   advect velocity + pigments (compute, semi-Lagrangian)
                 |
                 v
   add forces (gravity from tilt, Marangoni from evap. gradient)
                 |
                 v
   pressure projection (compute, Jacobi 20-40 iters)
                 |
                 v
   subtract pressure gradient -> divergence-free velocity
                 |
                 v
   pigment edge migration & settling (compute)
                 |
                 v
   spectral KM composite (compute) -> XYZ
                 |
                 v
   tonemap + sRGB encode (fragment) -> swapchain
```

## Source-view pattern

Each chapter's "demo" code lives ONCE inside an inert script:

```html
<script type="text/plain" class="demo-source" id="demo-1">
  // Live demo code goes here.
  // It executes via new Function(...)(ctx) with ctx={canvas, controls, PS}.
  ctx.controls.slider({label: 'water', min: 0, max: 1, value: 0.5});
</script>
```

`lib/source_view.js` reads its `textContent`, syntax-highlights into a
`<pre><code>` panel, and executes via `new Function('ctx', text)(ctx)`. This
way:

- The displayed source and the executing source can never drift.
- No `fetch` is needed (works under `file://`).
- A future "live edit textarea" is one line away — replace the `<pre>` with a
  `<textarea>` and re-evaluate on input.

## Sidebar pattern

`lib/sidebar.js` exports a chapter manifest and an `inject(currentId)`
function. Every chapter has an empty `<aside id="sidebar"></aside>` that
`sidebar.inject('06')` populates. No iframes (they handle relative paths
oddly under `file://`), no SSI, no template engine.

## Performance budget

| Track | Sim grid | Display | CPU/GPU | Target fps |
|---|---|---|---|---|
| Foundational ch. 5–10 | 256² Float32 fields | 512² canvas (nearest-neighbour upscale) | CPU | ≥30 |
| Foundational ch. 11–12 | 256² float textures | 512² | WebGL2 | ≥60 |
| Advanced (most) | 512² | 1024² | WebGPU | ≥60 |
| Advanced ch. 12 | 1024² | 1024² | WebGPU | ≥30 |
| Advanced (fallback) | 512² | 1024² | WebGL2 | ≥30 |

All scratch buffers are pre-allocated in `grid.create` / shader-init paths.
There must be **zero per-frame allocation** in the hot path. Garbage
collection pauses are visible at 60 fps.

## Cross-track invariants

1. The same `lib/pigments.js` (per-RGB K, S) and `assets/spectral_pigments.json.js`
   (31-band K, S) describe the same set of pigments by name. Spectral data is
   the source of truth; per-RGB data is derived (chapter 4 shows how, but in
   practice the file is generated once and committed).
2. Both tracks honour the same paper field semantics: `height` ∈ [0, 1] (deep
   = 1), `absorbency` ∈ [0, 1] (a sponge mask). Anything that consumes paper
   accepts both fields.
3. Both tracks share the same brush event format: `{x, y, pressure, water,
   pigment}` where coordinates are in sim-grid pixels.

## Adding a new chapter

1. Copy the closest existing chapter HTML as a template.
2. Add an entry to `PS.sidebar.CHAPTERS` in `lib/sidebar.js`.
3. Drop your demo code into a `<script type="text/plain" class="demo-source">`
   block.
4. Verify under `file://` in Chrome and Safari.

## What's intentionally absent

- **No tests.** The "test" is the visual demo. Each chapter calls out what
  to look for and what the failure modes look like.
- **No animations library.** RAF + plain math, on purpose, so it's
  inspectable.
- **No syntax-highlighter dependency.** A small regex highlighter lives in
  `lib/source_view.js`. It is intentionally limited — not a goal of the
  project to ship a perfect highlighter.
- **No accessibility framework.** Sliders are real `<input type="range">`
  elements. Demo canvases have ARIA labels. Beyond that, the focus is on the
  simulation, not on AA-grade UI tooling.
