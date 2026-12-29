/* =============================================================================
 * lib/advanced/coffee_ring.js — why a drying drop leaves a ring.
 *
 * Deegan et al. (1997): the edge of a drop is pinned to the paper. Water
 * evaporates everywhere, fastest at the thin edge, but the edge cannot retreat.
 * So liquid has to flow outward from the middle to replace what is lost, and it
 * takes the pigment along.
 *
 * We do not have to simulate that flow step by step, because the drop's shape
 * tells us everything:
 *
 *   SHAPE   Surface tension keeps the film in equilibrium, like a soap skin
 *           stretched over the outline:  ∇²s = -1 inside, s = 0 at the edge.
 *           The film is h = V · s, with only the volume V changing.
 *
 *   FLOW    Water is conserved. In every cell, whatever evaporation E·J takes
 *           and the shrinking shape E·s does not explain must flow in from the
 *           neighbours:  ∇·q = E · (s - J).  Take q = -∇φ and that is one more
 *           Poisson equation, ∇²φ = E · (J - s).
 *
 * Both are solved once per outline. After that a time step only moves pigment
 * with the velocity q / h. As the drop dries h goes to zero, so the flow gets
 * faster and faster: the "rush hour" that builds most of the ring at the end.
 *
 * STICKING. Once the film is thinner than a particle, the particle touches paper
 * and surface at once and stays put. So the flow does not sweep everything out
 * in the last instant; what was still in the middle leaves a faint tint.
 *
 * PACKING. Particles take up room. Once a spot at the edge is full, the next
 * ones stop just behind it, and the ring grows inward.
 *
 * MARANGONI flow is the opponent. Pigment and gum lower the surface tension
 * where they are concentrated. The surface is pulled toward higher tension, so
 * from the crowded edge back to the middle, and stirs pigment inward again.
 *
 * Public surface:
 *   PS.coffeeRing.create(w, h)            -> drop
 *   PS.coffeeRing.setShape(drop, mask)    -- mask: 1 inside the drop; resets it
 *   PS.coffeeRing.fill(drop, depth, load) -- water depth in the middle, pigment per depth
 *   PS.coffeeRing.prepare(drop, edge)     -- edge: 0 even evaporation .. 1 strongly
 *                                            faster at the rim; call after setShape
 *   PS.coffeeRing.step(drop, dt, { rate, marangoni })  -> false once dry
 *     drop.pigment  mass per cell    drop.height()  current film depth field
 *     drop.volume   1 = fresh, 0 = dry
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.grid, 'core.js + grid.js must load before advanced/coffee_ring.js');

  const C = (PS.coffeeRing = {});

  C.create = function (w, h) {
    const g = function () { return PS.grid.create(w, h); };
    const d = {
      w: w, h: h, mask: new Uint8Array(w * h),
      part: new Int16Array(w * h),    // which puddle a cell belongs to, 0 = dry
      // Double precision: the flow is a small difference between neighbouring
      // values, and in the flat middle float32 rounding would set its direction.
      shape: new Float64Array(w * h), // s, scaled so that its maximum is 1
      loss: new Float64Array(w * h),  // J, where water evaporates
      phi: new Float64Array(w * h),   // flow potential
      pigment: g(), next: g(), rhs: new Float64Array(w * h), film: g(),
      volume: 0, depth: 1, cells: 0, parts: 0, full: Infinity
    };
    d.height = function () {
      for (let i = 0; i < d.film.length; i++) d.film[i] = d.shape[i] * d.depth * d.volume;
      return d.film;
    };
    return d;
  };

  // Red-black SOR for ∇²x = b inside the mask. `closed` decides what the edge
  // does: false holds x at 0 there, true lets nothing flow through.
  function poisson(d, x, b, closed, sweeps) {
    const w = d.w, h = d.h, m = d.mask, OMEGA = 1.92;
    for (let k = 0; k < sweeps; k++) {
      for (let colour = 0; colour < 2; colour++) {
        for (let y = 1; y < h - 1; y++) {
          for (let xx = 1 + ((y + colour) & 1); xx < w - 1; xx += 2) {
            const i = y * w + xx;
            if (!m[i]) continue;
            let sum = 0, n = 0;
            if (m[i - 1]) { sum += x[i - 1]; n++; }
            if (m[i + 1]) { sum += x[i + 1]; n++; }
            if (m[i - w]) { sum += x[i - w]; n++; }
            if (m[i + w]) { sum += x[i + w]; n++; }
            if (!closed) n = 4;                      // outside neighbours count as 0
            if (n === 0) continue;
            x[i] += OMEGA * ((sum - b[i]) / n - x[i]);
          }
        }
      }
    }
  }

  C.setShape = function (d, mask) {
    d.cells = 0;
    const w = d.w, h = d.h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        // Keep a dry border so the solver never has to look off the page.
        d.mask[i] = mask[i] && x > 0 && y > 0 && x < w - 1 && y < h - 1 ? 1 : 0;
        d.cells += d.mask[i];
      }
    }
    d.shape.fill(0);
    d.pigment.fill(0);
    d.volume = 0;
    if (d.cells === 0) return;
    label(d);
    d.rhs.fill(-1);
    poisson(d, d.shape, d.rhs, false, 400);
    let top = 0;
    for (let i = 0; i < d.shape.length; i++) if (d.shape[i] > top) top = d.shape[i];
    for (let i = 0; i < d.shape.length; i++) d.shape[i] /= top;
  };

  // Number the puddles: water cannot cross from one to another, so each has to
  // balance its own books.
  function label(d) {
    const stack = [];
    d.part.fill(0);
    d.parts = 0;
    for (let start = 0; start < d.mask.length; start++) {
      if (!d.mask[start] || d.part[start]) continue;
      d.parts++;
      d.part[start] = d.parts;
      stack.push(start);
      while (stack.length) {
        const i = stack.pop();
        [i - 1, i + 1, i - d.w, i + d.w].forEach(function (j) {
          if (d.mask[j] && !d.part[j]) { d.part[j] = d.parts; stack.push(j); }
        });
      }
    }
  }

  C.fill = function (d, depth, load) {
    d.depth = depth;
    d.volume = 1;
    d.full = 5 * depth * load;             // densest packing, in pigment per cell
    for (let i = 0; i < d.shape.length; i++) d.pigment[i] = d.shape[i] * depth * load;
  };

  C.prepare = function (d, edge) {
    if (d.cells === 0) return;
    let sumS = 0;
    const partS = new Float64Array(d.parts + 1), partJ = new Float64Array(d.parts + 1);
    for (let i = 0; i < d.shape.length; i++) {
      // Diffusion-limited evaporation grows like one over the square root of
      // the film depth; `edge` blends from "same everywhere" to that.
      d.loss[i] = d.mask[i] ? Math.pow(d.shape[i] + 0.02, -0.5 * edge) : 0;
      partJ[d.part[i]] += d.loss[i];
      partS[d.part[i]] += d.shape[i];
      sumS += d.shape[i];
    }
    // Within each puddle, losses and shrinking must add up to the same amount:
    // the right-hand side has to sum to zero, or no closed flow can satisfy it.
    // (This also means that all puddles dry at the same pace.)
    d.sumShape = sumS;
    for (let i = 0; i < d.rhs.length; i++) {
      const k = d.part[i];
      if (k) d.loss[i] *= partS[k] / partJ[k] / sumS;
      d.rhs[i] = k ? d.loss[i] - d.shape[i] / sumS : 0;
    }
    d.phi.fill(0);
    poisson(d, d.phi, d.rhs, true, 400);
  };

  // The velocity is q / h and grows without limit as h goes to zero. What stays
  // bounded is the distance travelled while the volume shrinks by a given
  // FACTOR: going from 2% to 1% moves pigment as far as from 100% to 50%. So we
  // never let more than 4% of the remaining water go in one substep, which makes
  // the substeps short exactly when the flow is fast.
  C.step = function (d, dt, o) {
    let left = o.rate * dt;
    const pace = d.volume > 0 && left > 0 ? dt / left : 0;     // seconds per unit of volume
    while (left > 0 && d.volume > 0) {
      const drop = Math.min(left, 0.04 * d.volume);
      advance(d, drop, drop * pace, o.marangoni || 0);
      left -= drop;
      d.volume -= drop;
      if (d.volume < 2e-3) d.volume = 0;                       // the rest just soaks in
    }
    return d.volume > 0;
  };

  const PARTICLE = 0.01;           // particle size, in units of film depth
  const PULL = 400;                // Marangoni strength at slider value 1

  function advance(d, drop, dt, marangoni) {
    const w = d.w, h = d.h, m = d.mask, s = d.shape, p = d.pigment;
    const total = d.sumShape * d.depth;                // water in the fresh drop
    const flowOut = drop * total;                      // water that has to move, per unit of φ
    const film = d.depth * d.volume;
    d.next.set(p);

    // Pigment crossing the wall between i and j: flow times concentration
    // upstream, never more than a fifth of what is there.
    function wall(i, j) {
      if (!m[i] || !m[j]) return;
      if (Math.max(s[i], s[j]) * film < PARTICLE) return;
      const hi = Math.max(s[i] * film, 1e-4), hj = Math.max(s[j] * film, 1e-4);
      const ci = p[i] / hi, cj = p[j] / hj;
      const q = flowOut * (d.phi[i] - d.phi[j]);
      let move = q > 0 ? q * ci : q * cj;
      if (marangoni > 0) {
        // Tension falls with concentration, so the surface drags toward the
        // clearer side, the harder the deeper the film. Dividing by the sum
        // makes the pull depend on the contrast, not on the paint strength.
        move += marangoni * dt * Math.min(hi, hj) * PULL * (ci - cj) / (1 + ci + cj);
      }
      const limit = 0.2 * (move > 0 ? p[i] : p[j]);
      move = PS.clamp(move, -limit, limit);
      // The fuller the target, the less fits in.
      move *= Math.max(0, 1 - (move > 0 ? p[j] : p[i]) / d.full);
      d.next[i] -= move;
      d.next[j] += move;
    }
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!m[i]) continue;
        wall(i, i + 1);
        wall(i, i + w);
      }
    }
    const t = d.pigment; d.pigment = d.next; d.next = t;
  }

})();
