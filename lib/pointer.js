/* =============================================================================
 * lib/pointer.js — pointer input for the painting canvases.
 *
 * Every paintable demo needs the same plumbing: map display pixels to sim
 * cells, capture the pointer so a stroke survives leaving the canvas, read pen
 * pressure, and end the stroke however it ends. It lives here once so a fix
 * reaches every chapter.
 *
 * Public surface:
 *   PS.pointer.attach(canvas, { w, h, down, move, up }) -> detach()
 *     w, h        size of the sim grid the coordinates are mapped to. Either a
 *                 number or a function returning one (for resizable grids).
 *     down(pt)    pt = { x, y, pressure } in sim cells
 *     move(pt)    only called while the pointer is held down
 *     up()        called exactly once per down(), for release, cancel or loss
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before pointer.js');

  const P = (PS.pointer = {});

  P.attach = function (canvas, opts) {
    // The pointer that owns the current stroke. Tracking the id ignores a
    // second finger or a resting palm instead of joining the two positions
    // with a line across the page.
    let activeId = null;

    function size(v) { return typeof v === 'function' ? v() : v; }

    function toSim(e) {
      const r = canvas.getBoundingClientRect();
      return {
        x: (e.clientX - r.left) * (size(opts.w) / r.width),
        y: (e.clientY - r.top) * (size(opts.h) / r.height),
        // Only a pen measures pressure. A mouse always reports 0.5 while
        // pressed and many touch screens report 0, so treat both as full.
        pressure: e.pointerType === 'pen' ? e.pressure : 1
      };
    }

    function onDown(e) {
      if (activeId !== null || e.button !== 0) return;
      activeId = e.pointerId;
      // Capture fails if the pointer is already gone (a very fast tap). The
      // stroke still works inside the canvas, so carry on without it.
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* see above */ }
      if (opts.down) opts.down(toSim(e));
    }

    function onMove(e) {
      if (e.pointerId !== activeId || !opts.move) return;
      // Browsers merge fast moves into one event per frame. The merged-away
      // positions are still available and keep quick curves smooth.
      const all = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      if (all.length === 0) { opts.move(toSim(e)); return; }
      for (let i = 0; i < all.length; i++) opts.move(toSim(all[i]));
    }

    function onEnd(e) {
      if (e.pointerId !== activeId) return;
      activeId = null;
      if (opts.up) opts.up();
    }

    const handlers = {
      pointerdown: onDown,
      pointermove: onMove,
      pointerup: onEnd,
      pointercancel: onEnd,          // the OS took over (scroll, call, gesture)
      lostpointercapture: onEnd      // capture was dropped without an "up"
    };
    Object.keys(handlers).forEach(function (k) { canvas.addEventListener(k, handlers[k]); });
    return function detach() {
      Object.keys(handlers).forEach(function (k) { canvas.removeEventListener(k, handlers[k]); });
    };
  };

})();
