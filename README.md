# paint-sim — Learn-by-building Digital Watercolor Simulation

A self-contained, browser-based course that teaches you how digital watercolor
simulation works by building it from scratch in plain JavaScript and shaders.

Every page is hand-written HTML + JS that you can open by **double-clicking the
file** — there is no server, no build step, no `npm install`. Open
[`index.html`](./index.html) in any modern browser (Chrome, Safari, Firefox,
Edge) and start at chapter 01.

---

## What's inside

The project has **two parallel tracks**:

### 1. Foundations — `chapters/`

Pure Canvas 2D, then a small WebGL2 port. Designed so you can read every line
of every module top-to-bottom.

| # | Chapter | What you learn |
|---|---|---|
| 01 | Intro & canvas setup | Brush stroke on a plain canvas, RAF loop |
| 02 | RGB additive mixing | Why screens add colour the way they do |
| 03 | Subtractive (CMY) | Naive paint mixing — and why it falls short |
| 04 | Kubelka–Munk | Reflectance-based pigment mixing (per-RGB) |
| 05 | Paper & brush | Procedural paper, brush stamp & strokes |
| 06 | Wet-on-dry | Single-pass deposition, no flow yet |
| 07 | Capillary wet-on-wet | Water diffusion through paper fibres |
| 08 | Fluid flow | Curtis-style shallow-water solver |
| 09 | Edge darkening & granulation | Pigment migration to drying edges |
| 10 | Backruns | Cauliflower blooms from wetness gradients |
| 11 | WebGL2 transition | The same sim ported to fragment shaders |
| 12 | Paint app | Everything wired into a working app |

### 2. Realistic simulation — `advanced/`

Physically-honest implementations: spectral colour, Stam Stable Fluids with
pressure projection, SPH, lattice-Boltzmann, Marangoni edge physics, and the
full sRGB ↔ spectral ↔ CIE pipeline. **WebGPU is the primary backend**
(compute shaders), with a **WebGL2 fragment-shader fallback** so it still runs
where WebGPU is unavailable.

| # | Chapter | What you learn |
|---|---|---|
| 01 | GPU primer | Compute workgroups, ping-pong textures, buffers |
| 02 | Spectral colour | sRGB ↔ 31-band ↔ CIE 1931 round-trips |
| 03 | Spectral K–M | Why blue + yellow finally makes green |
| 04 | Stable Fluids | Advection, diffusion, Jacobi pressure projection |
| 05 | Shallow water (GPU) | Curtis on the GPU at 1024² |
| 06 | SPH water | Free-surface droplets, particle compute |
| 07 | Lattice-Boltzmann | D2Q9 streaming for capillary diffusion |
| 08 | Paper-coupled transport | Anisotropic, fibre-aligned diffusion |
| 09 | Multi-layer pigment | Glaze stacks, lifting, granulation as height |
| 10 | Edge physics | Marangoni flow, the coffee-ring effect |
| 11 | Rendering pipeline | Spectral → XYZ → tonemap → display |
| 12 | Realistic paint app | Full WebGPU pipeline with 16-bit save |

---

## How to run

1. Clone or download this directory.
2. **Double-click `index.html`** — it opens in your default browser.
3. The sidebar on every page links to the next chapter. Read the prose, watch
   the demo, then open the source-view panel and read the actual code.

No `npm`, no Node, no Python, no Docker. The directory is meant to keep
working if you copy it to a USB stick.

> **Browser caveats for the advanced track**
> - WebGPU works under `file://` in Chrome and Edge by default.
> - Safari 18+ on macOS/iOS needs Settings → Feature Flags → WebGPU enabled.
> - Firefox needs `dom.webgpu.enabled` set to `true` in `about:config`.
> - If WebGPU is unavailable, the advanced pages automatically fall back to
>   WebGL2 and show a banner explaining what happened.

---

## Project layout

```
paint-sim/
├── index.html               # landing page + chapter index
├── css/                     # site.css (chrome) + demo.css (canvases, controls)
├── lib/                     # shared library (no ES modules — globals on window.PS)
│   ├── core.js color.js km.js pigments.js
│   ├── grid.js paper.js brush.js render.js
│   ├── pigment_layer.js capillary.js fluid.js
│   ├── controls.js source_view.js sidebar.js
│   ├── gl/                  # WebGL2 backend (chapter 11+)
│   └── advanced/            # WebGPU backend, spectral, Stam, SPH, LBM
├── assets/                  # data as .json.js (window.PS_*) — never fetch()ed
├── shaders/                 # WGSL (.wgsl) and GLSL (.frag), each paired with a .js
│                            # wrapper that assigns the source to window.PS_SHADER.*
├── chapters/                # foundational track HTML pages
└── advanced/                # advanced track HTML pages
```

**Why the unusual conventions?** Because the project is required to run from
`file://` with no server. That rules out:

- ES modules (`import` / `export`) — they are blocked under `file://`.
- `fetch()` of local files — also blocked under `file://`.
- Any bundler, transpiler, or build step.

So shared code attaches to a `window.PS` namespace, data is shipped as
`.json.js` files that assign to `window.PS_*`, and shaders are paired with
JS wrappers that do `window.PS_SHADER.<name> = "..."`.

---

## Conceptual roadmap

The chapters are ordered so that each one builds on the last. If you have
never touched watercolor simulation, read **chapters 01–05 in order**. After
that you can pick topics by interest. The advanced track assumes you've read
the corresponding foundational chapter first.

Academic anchors:

- **Curtis et al., 1997** — *Computer-Generated Watercolor* (SIGGRAPH).
  The three-layer shallow-water + pigment-deposition + capillary model that
  the foundational fluid solver is based on.
- **Kubelka & Munk, 1931** — Reflectance-based pigment mixing. The
  foundational track does this per-RGB-channel; the advanced track extends to
  31 spectral bands.
- **Stam, 1999** — *Stable Fluids*. Used in the advanced Stable-Fluids
  chapter for incompressible flow with Jacobi pressure projection.
- **Jakob & Hanika, 2019** — *A Low-Dimensional Function Space for Efficient
  Spectral Upsampling*. Used in the advanced spectral chapter for
  sRGB → spectrum upsampling.

---

## License

MIT, copyright "digster". See [`LICENSE`](./LICENSE).
