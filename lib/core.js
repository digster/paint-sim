/* =============================================================================
 * lib/core.js — the root of the shared paint-sim namespace.
 *
 * Every other module attaches itself to `window.PS`. We do this instead of ES
 * modules because the project runs from `file://`, where the browser blocks
 * `import` and `fetch`. Classic <script src> tags + a single global is the
 * simplest pattern that survives that constraint.
 *
 * Load order: core.js MUST be loaded before any other lib/ file. Page <head>
 * blocks list it first.
 *
 * Public surface:
 *   PS.clamp(x, lo, hi)
 *   PS.lerp(a, b, t)
 *   PS.smoothstep(edge0, edge1, x)
 *   PS.rng(seed)               -- seedable PRNG (xorshift32) -> () => float in [0,1)
 *   PS.raf(stepFn, canvas)     -- requestAnimationFrame loop with dt in seconds.
 *                                 Sleeps while the canvas is off screen, or once
 *                                 stepFn returns false, until the demo is touched
 *   PS.fps()                   -- moving-average fps tracker
 *   PS.assert(cond, msg)
 * =========================================================================== */

(function () {
  'use strict';

  // If a previous script tag created PS, reuse it. This lets pages load lib
  // modules in any order without overwriting each other.
  const PS = (window.PS = window.PS || {});

  // ---------------------------------------------------------------------------
  // Math helpers. Hot-path-friendly: no allocations, no destructuring.
  // ---------------------------------------------------------------------------

  PS.clamp = function (x, lo, hi) {
    // Branchless on most JITs after warmup. Order of comparisons matters when
    // x is NaN — `x < lo` is false, `x > hi` is false, returns x (NaN).
    // Callers that need NaN-safety should validate input themselves.
    return x < lo ? lo : x > hi ? hi : x;
  };

  PS.lerp = function (a, b, t) {
    // Standard linear interpolation. `a + (b - a) * t` is preferred over
    // `(1 - t) * a + t * b` because the latter can drift when t is near 1
    // due to floating-point cancellation (a small loss but visible in long
    // simulations).
    return a + (b - a) * t;
  };

  PS.smoothstep = function (edge0, edge1, x) {
    // GLSL-style smoothstep: cubic Hermite interpolation with zero gradient
    // at the boundaries. Useful for soft brush stamps and feathered masks.
    const t = PS.clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  // ---------------------------------------------------------------------------
  // Seedable PRNG. Why not Math.random? Because demos that depend on noise
  // (paper texture, brush jitter) should be reproducible — given a seed the
  // user should see the same paper texture every time they reload.
  //
  // xorshift32 is fast, has period 2^32 - 1, and is more than enough for
  // visual noise. It is NOT cryptographically secure.
  // ---------------------------------------------------------------------------

  PS.rng = function (seed) {
    let s = (seed | 0) || 1;          // 0 is an invalid xorshift state.
    return function () {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      // Convert signed 32-bit int to a float in [0, 1).
      // (s >>> 0) makes it unsigned; / 2^32 normalises.
      return (s >>> 0) / 4294967296;
    };
  };

  // ---------------------------------------------------------------------------
  // RAF loop. Calls stepFn(dtSeconds, activeSeconds) once per frame.
  //
  // A dry painting looks the same in every frame, yet a naive loop redraws it
  // sixty times a second for as long as the page is open. So the loop sleeps:
  //
  //   - when stepFn returns `false`, meaning "nothing will change by itself";
  //   - while `canvas` is scrolled out of view.
  //
  // It wakes when the reader touches anything inside the surrounding .demo (the
  // canvas or a control), when the canvas scrolls back in, or on loop.wake().
  //
  // Without a canvas it simply runs forever. Returns { stop(), wake() }.
  // dt is clamped to a quarter-second; time spent asleep never counts.
  // ---------------------------------------------------------------------------

  PS.raf = function (stepFn, canvas) {
    let last = null;            // timestamp of the previous frame, null after a pause
    let active = 0;             // seconds spent running
    let scheduled = false, stopped = false, idle = false, visible = true;

    function schedule() {
      if (scheduled || stopped || idle || !visible) return;
      scheduled = true;
      requestAnimationFrame(tick);
    }
    function tick(now) {
      scheduled = false;
      if (stopped || !visible) { last = null; return; }
      const dt = last === null ? 1 / 60 : PS.clamp((now - last) / 1000, 0, 0.25);
      last = now;
      active += dt;
      idle = stepFn(dt, active) === false;
      if (idle) last = null;
      schedule();
    }
    function wake() { idle = false; schedule(); }

    if (canvas) {
      const demo = canvas.closest('.demo') || canvas;
      // Capture phase: the loop is awake before the demo's own handler runs.
      ['pointerdown', 'pointermove', 'input', 'change', 'click', 'keydown'].forEach(function (type) {
        demo.addEventListener(type, function (e) {
          // Hovering is not touching: only a pressed pointer wakes the loop.
          if (type !== 'pointermove' || e.buttons) wake();
        }, true);
      });
      if (typeof IntersectionObserver === 'function') {
        new IntersectionObserver(function (entries) {
          visible = entries[entries.length - 1].isIntersecting;
          schedule();
        }).observe(canvas);
      }
    }

    schedule();
    return { stop: function () { stopped = true; }, wake: wake };
  };

  // ---------------------------------------------------------------------------
  // FPS tracker. Pass each frame's dt into update(); read get() for a smoothed
  // fps that is stable enough to display in a HUD without flickering.
  // ---------------------------------------------------------------------------

  PS.fps = function (smoothing) {
    // EMA — 0.05 is a comfortable default (responds to changes within ~20
    // frames).
    const a = smoothing == null ? 0.05 : smoothing;
    let avg = 0;
    return {
      update: function (dt) {
        if (dt <= 0) return;
        const inst = 1 / dt;
        avg = avg === 0 ? inst : avg + a * (inst - avg);
      },
      get: function () { return avg; },
      reset: function () { avg = 0; }
    };
  };

  // ---------------------------------------------------------------------------
  // Tiny assert — throws on failure, with a `[paint-sim]` prefix. Used inside
  // simulation code where the failure mode would otherwise be silent (NaNs,
  // wrong array lengths). Cheap when not failing.
  // ---------------------------------------------------------------------------

  PS.assert = function (cond, msg) {
    if (!cond) {
      const m = '[paint-sim] assertion failed: ' + (msg || '(no message)');
      console.error(m);
      throw new Error(m);
    }
  };

  // ---------------------------------------------------------------------------
  // Two-pi and other small constants used throughout the lib.
  // ---------------------------------------------------------------------------

  PS.TAU = Math.PI * 2;

})();
