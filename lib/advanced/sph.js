/* =============================================================================
 * lib/advanced/sph.js — droplets made of particles (2D, seen from the side).
 *
 * Smoothed Particle Hydrodynamics: no grid, just particles that carry mass. A
 * particle's density is a weighted count of its neighbours within radius h,
 *
 *     ρ_i = Σ_j (1 - r_ij / h)²
 *
 * and everything else follows from wanting that density to be right.
 *
 * Textbook SPH (Müller 2003) turns density into pressure, pressure into force
 * and integrates the force. That is easy to explain and hard to keep alive:
 * stiff water needs tiny time steps or it explodes. We use the variant by
 * Clavet, Beaudoin & Poulin (2005), which moves positions directly:
 *
 *   1. apply gravity and viscosity to the velocities
 *   2. move every particle to where it would go
 *   3. "double density relaxation": too crowded? push apart. Too sparse? pull
 *      together. A second, sharper density keeps particles from clumping.
 *   4. the velocity is however far the particle ended up moving, over dt
 *
 * Because step 4 measures the result, a push can never add more speed than the
 * distance it covered. The pull in step 3 also gives surface tension for free:
 * a particle at the surface has neighbours on one side only, so it is drawn in.
 *
 * Neighbour search uses a uniform grid with cell size h: all neighbours are in
 * the 3 x 3 cells around a particle. That turns n² pairs into roughly 20 n.
 *
 * Public surface:
 *   PS.sph.create({ w, h, radius, max }) -> state
 *     w, h: size of the box in pixels; radius: kernel radius h
 *     state: { n, x, y, vx, vy, density }   (typed arrays, first n entries used)
 *   PS.sph.addDrop(state, cx, cy, r, vx, vy)   -> number of particles added
 *   PS.sph.step(state, { dt, gravity, stiffness, restDensity, viscosity })
 *   PS.sph.remove(state, i)
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before advanced/sph.js');

  const S = (PS.sph = {});

  S.create = function (o) {
    const max = o.max || 1500;
    const f = function () { return new Float32Array(max); };
    const cols = Math.ceil(o.w / o.radius), rows = Math.ceil(o.h / o.radius);
    return {
      w: o.w, h: o.h, radius: o.radius, max: max, n: 0,
      x: f(), y: f(), vx: f(), vy: f(), density: f(),
      px: f(), py: f(),                          // positions before the move
      // Grid as linked lists: head[cell] -> particle, next[particle] -> particle.
      cols: cols, rows: rows,
      head: new Int32Array(cols * rows), next: new Int32Array(max)
    };
  };

  S.addDrop = function (s, cx, cy, r, vx, vy) {
    const gap = s.radius * 0.5;                  // close to the spacing at rest
    let added = 0;
    for (let y = -r; y <= r; y += gap) {
      for (let x = -r; x <= r; x += gap) {
        if (x * x + y * y > r * r || s.n >= s.max) continue;
        const i = s.n++;
        // A perfect lattice would stay stacked; a little jitter breaks it.
        s.x[i] = PS.clamp(cx + x + ((i * 7) % 5 - 2) * 0.05 * gap, 1, s.w - 1);
        s.y[i] = PS.clamp(cy + y + ((i * 3) % 5 - 2) * 0.05 * gap, 1, s.h - 1);
        s.vx[i] = vx || 0;
        s.vy[i] = vy || 0;
        added++;
      }
    }
    return added;
  };

  // Order does not matter, so fill the hole with the last particle.
  S.remove = function (s, i) {
    const last = --s.n;
    [s.x, s.y, s.vx, s.vy, s.density].forEach(function (a) { a[i] = a[last]; });
  };

  function buildGrid(s) {
    s.head.fill(-1);
    for (let i = 0; i < s.n; i++) {
      const c = cellOf(s, i);
      s.next[i] = s.head[c];
      s.head[c] = i;
    }
  }
  function cellOf(s, i) {
    const cx = PS.clamp((s.x[i] / s.radius) | 0, 0, s.cols - 1);
    const cy = PS.clamp((s.y[i] / s.radius) | 0, 0, s.rows - 1);
    return cy * s.cols + cx;
  }

  // Collect the neighbours of particle i into `list`; returns how many.
  const list = new Int32Array(256), dist = new Float32Array(256);
  function neighbours(s, i, after) {
    const h = s.radius, h2 = h * h;
    const cx = PS.clamp((s.x[i] / h) | 0, 0, s.cols - 1), cy = PS.clamp((s.y[i] / h) | 0, 0, s.rows - 1);
    let k = 0;
    for (let gy = Math.max(0, cy - 1); gy <= Math.min(s.rows - 1, cy + 1); gy++) {
      for (let gx = Math.max(0, cx - 1); gx <= Math.min(s.cols - 1, cx + 1); gx++) {
        for (let j = s.head[gy * s.cols + gx]; j >= 0; j = s.next[j]) {
          // `after` visits each pair once instead of twice.
          if (after ? j <= i : j === i) continue;
          const dx = s.x[j] - s.x[i], dy = s.y[j] - s.y[i], d2 = dx * dx + dy * dy;
          if (d2 < h2 && k < list.length) { list[k] = j; dist[k++] = Math.sqrt(d2); }
        }
      }
    }
    return k;
  }

  S.step = function (s, o) {
    const dt = o.dt, h = s.radius, n = s.n;
    const rest = o.restDensity != null ? o.restDensity : 3;
    const K = o.stiffness != null ? o.stiffness : 400;
    const visc = o.viscosity != null ? o.viscosity : 0.1;

    // 1. Forces. Viscosity: neighbours that approach each other share momentum.
    for (let i = 0; i < n; i++) s.vy[i] += (o.gravity != null ? o.gravity : 600) * dt;
    buildGrid(s);
    for (let i = 0; i < n; i++) {
      const k = neighbours(s, i, true);
      for (let a = 0; a < k; a++) {
        const j = list[a], r = Math.max(dist[a], 1e-4);
        const nx = (s.x[j] - s.x[i]) / r, ny = (s.y[j] - s.y[i]) / r;
        const closing = (s.vx[i] - s.vx[j]) * nx + (s.vy[i] - s.vy[j]) * ny;
        if (closing <= 0) continue;
        // Never exchange more than the closing speed itself.
        const push = 0.5 * closing * Math.min(1, visc * (1 - r / h) * 60 * dt);
        s.vx[i] -= push * nx; s.vy[i] -= push * ny;
        s.vx[j] += push * nx; s.vy[j] += push * ny;
      }
    }

    // 2. Move everyone to where they would go.
    for (let i = 0; i < n; i++) {
      s.px[i] = s.x[i]; s.py[i] = s.y[i];
      s.x[i] += s.vx[i] * dt; s.y[i] += s.vy[i] * dt;
    }
    walls(s);

    // 3. Double density relaxation.
    buildGrid(s);
    const near = 2 * K, dt2 = dt * dt;
    for (let i = 0; i < n; i++) {
      const k = neighbours(s, i, false);
      let rho = 0, rhoNear = 0;
      for (let a = 0; a < k; a++) {
        const q = 1 - dist[a] / h;
        rho += q * q; rhoNear += q * q * q;
      }
      s.density[i] = rho;
      const P = K * (rho - rest), PNear = near * rhoNear;
      let mx = 0, my = 0;
      for (let a = 0; a < k; a++) {
        const j = list[a], r = Math.max(dist[a], 1e-4), q = 1 - r / h;
        // Limit each push to a fraction of h, so that a pile-up relaxes over a
        // few frames instead of blowing apart in one.
        const D = PS.clamp(dt2 * (P * q + PNear * q * q), -0.1 * h, 0.1 * h) * 0.5;
        const nx = (s.x[j] - s.x[i]) / r, ny = (s.y[j] - s.y[i]) / r;
        s.x[j] += D * nx; s.y[j] += D * ny;
        mx -= D * nx; my -= D * ny;
      }
      s.x[i] += mx; s.y[i] += my;
    }
    walls(s);

    // 4. Velocity is what actually happened.
    for (let i = 0; i < n; i++) {
      s.vx[i] = (s.x[i] - s.px[i]) / dt;
      s.vy[i] = (s.y[i] - s.py[i]) / dt;
    }
  };

  function walls(s) {
    for (let i = 0; i < s.n; i++) {
      s.x[i] = PS.clamp(s.x[i], 1, s.w - 1);
      if (s.y[i] < 1) s.y[i] = 1;
      if (s.y[i] > s.h - 1) {
        // Paper is not ice: keep a drop from sliding around for ever.
        s.y[i] = s.h - 1;
        s.x[i] = s.px[i] + (s.x[i] - s.px[i]) * 0.8;
      }
    }
  }

})();
