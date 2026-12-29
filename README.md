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

Pure Canvas 2D, then a WebGL2 port of the same simulation. Designed so you can
read every line of every module top-to-bottom.

| # | Chapter | What you learn |
|---|---|---|
| 01 | Intro & canvas setup | Brush stroke on a plain canvas, RAF loop |
| 02 | RGB additive mixing | Why screens add colour the way they do |
| 03 | Subtractive mixing | Colours as filters: multiply, don't average |
| 04 | Kubelka–Munk | Absorption, scattering, and what three channels cannot see |
| 05 | Paper & brush | Procedural paper, brush stamps & strokes |
| 06 | Wet-on-dry | Suspended and deposited pigment |
| 07 | Capillary wet-on-wet | Water creeping through paper fibres |
| 08 | Fluid flow | Shallow-water solver that never loses a drop |
| 09 | Edge darkening & granulation | Dark rims, and pigment in paper valleys |
| 10 | Backruns | Cauliflower blooms from a drop of clean water |
| 11 | WebGL2 transition | The same simulation in fragment shaders, side by side |
| 12 | Paint app | Everything wired into an app with undo and export |

### 2. Realistic simulation — `advanced/`

Spectral colour, pressure projection, particles, lattice-Boltzmann, coffee-ring
physics. Every chapter has a live demo.

| # | Chapter | What you learn | Demo runs on |
|---|---|---|---|
| 01 | GPU primer | Compute shaders, workgroups, ping-pong, honest timing | WebGPU, else WebGL2, else CPU |
| 02 | Spectral colour | sRGB ↔ 31 bands ↔ CIE 1931, solved exactly | CPU |
| 03 | Spectral K–M | Why yellow + Ultramarine is green and not grey | CPU |
| 04 | Stable Fluids | Pressure projection, Jacobi against SOR | CPU |
| 05 | Shallow water (GPU) | Up to 1024 × 768 cells, masking fluid as walls | WebGL2 |
| 06 | SPH water | Droplets made of particles | CPU |
| 07 | Lattice-Boltzmann | Diffusion without a Laplacian, compared with a stencil | CPU |
| 08 | Paper-coupled transport | Ink that follows the paper's fibres | WebGPU, else WebGL2, else CPU |
| 09 | Multi-layer pigment | Glazes: when the order of layers matters | CPU |
| 10 | Edge physics | The coffee ring, and the flow that undoes it | CPU |
| 11 | Rendering pipeline | Paint under lamps and daylight, tone curves | CPU |
| 12 | Realistic paint app | Stable Fluids + spectral colour, 16-bit PNG export | CPU + WebGL2 |

---

## The paint apps

Chapter 12 of each track is a small painting program.

| Key | Action |
|---|---|
| `1`–`8` | choose a pigment |
| `[` `]` | smaller / larger brush |
| `W` | switch between paint and clean water |
| `Space` | pause the simulation |
| `Ctrl`/`Cmd` + `Z` | undo, with `Shift` redo |

Shortcuts work while the pointer is over the demo. Saving renders the painting
again at four times the simulation resolution; the advanced app writes 16 bits
per channel.

---

## How to run

1. Clone or download this directory.
2. **Double-click `index.html`** — it opens in your default browser.
3. The sidebar on every page links to the next chapter. Read the prose, watch
   the demo, then open the source-view panel and read the actual code.

No `npm`, no Node, no Python, no Docker. The directory is meant to keep
working if you copy it to a USB stick.

> **WebGPU** is used by advanced chapters 01 and 08 and is optional: they fall
> back to WebGL2 on their own. It is on by default in Chrome and Edge, in
> Safari 26, and in Firefox 141+ on Windows and 145+ on Apple Silicon Macs. For
> other platforms see the
> [implementation status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status).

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
│   ├── pointer.js controls.js source_view.js sidebar.js
│   ├── paint_ui.js png16.js # undo, brush outline, shortcuts; 16-bit export
│   ├── gl/                  # the simulation as WebGL2 shaders
│   └── advanced/            # spectral colour, Stam, SPH, LBM, glazes, coffee ring, WebGPU helpers
├── assets/                  # data as .json.js (window.PS_*) — never fetch()ed
├── shaders/                 # WGSL (.wgsl) and GLSL (.frag), each paired with a .js
│                            # wrapper that assigns the source to window.PS_SHADER.*
├── chapters/                # foundational track HTML pages
├── advanced/                # advanced track HTML pages
├── tools/                   # regenerate shader wrappers and pigment data
└── tests/                   # Node's built-in test runner; browser tests need Playwright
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

## Working on the code

You only need Node 22 or newer for this, never for reading the course.

```bash
node --test "tests/*.test.js"
```

```bash
node --test "tests/browser/*.test.js"
```

The first command checks the physics and the colour math. The second opens the
real pages over `file://` in Chromium and looks at canvas pixels; it needs
[Playwright](https://playwright.dev) and skips itself when that is missing.

After editing a `.wgsl` or `.frag` file, or a pigment curve, regenerate what is
derived from it:

```bash
node tools/wrap_shaders.js
```

```bash
node tools/build_pigments.js
```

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
- **Stam, 1999** — *Stable Fluids*. Semi-Lagrangian advection and pressure
  projection (advanced 04 and 12).
- **Jakob & Hanika, 2019** — *A Low-Dimensional Function Space for Efficient
  Spectral Upsampling*. sRGB → spectrum with three coefficients, solved at run
  time instead of read from a table (advanced 02).
- **Clavet, Beaudoin & Poulin, 2005** — *Particle-based Viscoelastic Fluid
  Simulation*. The droplet model of advanced 06.
- **Deegan et al., 1997** and **Hu & Larson, 2006** — the coffee ring, and how
  Marangoni flow reverses it (advanced 10).

---

## License

MIT, copyright "digster". See [`LICENSE`](./LICENSE).
