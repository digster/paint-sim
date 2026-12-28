/* A small headless version of the chapter 08-10 pipeline, shared by physics tests. */
'use strict';

function makeScene(PS, w, h, paperOpts) {
  const g = () => PS.grid.create(w, h);
  return {
    w, h, paper: PS.paper.generate(w, h, paperOpts || { type: 'cold-press', seed: 5 }),
    state: { w, h, water: g(), u: g(), v: g(), scratch: { uTmp: g(), vTmp: g(), wTmp: g() } },
    suspended: g(), deposited: g(), tmp: g()
  };
}

/** Advance the scene. Rates default to chapter 09's sliders. */
function run(PS, s, seconds, o) {
  const p = Object.assign({ hz: 60, cap: 1.5, visc: 0.5, edge: 6, settle: 1.2, density: 1.4,
    granulation: 0, evap: 0.14, lift: 0, tiltX: 0, tiltY: 0 }, o);
  const dt = 1 / p.hz, st = s.state;
  for (let f = 0; f < seconds * p.hz; f++) {
    PS.capillary.step(st.water, s.tmp, s.paper.absorbency, s.w, s.h, dt, p.cap);
    st.water.set(s.tmp);
    PS.fluid.step(st, { dt, viscosity: p.visc, tiltX: p.tiltX, tiltY: p.tiltY });
    PS.pigmentLayer.advect(s.suspended, s.tmp, st.u, st.v, dt, s.w, s.h);
    s.suspended.set(s.tmp);
    PS.pigmentLayer.edgeMigrate(s.suspended, s.tmp, st.water, dt, p.edge, s.w, s.h);
    s.suspended.set(s.tmp);
    if (p.lift) PS.pigmentLayer.lift(s.suspended, s.deposited, st.water, dt, p.lift);
    PS.pigmentLayer.settle(s.suspended, s.deposited, st.water, dt, p.settle, p.density,
      s.paper.height, p.granulation);
    PS.capillary.evaporate(st.water, dt, p.evap);
  }
}

/** Mean of `field` over a ring around (cx, cy). */
function ring(field, w, h, cx, cy, r0, r1) {
  let s = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x - cx, y - cy);
    if (d >= r0 && d < r1) { s += field[y * w + x]; n++; }
  }
  return n ? s / n : 0;
}

module.exports = { makeScene, run, ring };
