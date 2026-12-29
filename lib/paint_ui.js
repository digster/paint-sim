/* =============================================================================
 * lib/paint_ui.js — what makes a paint demo feel like an app.
 *
 * Shared by the two paint apps (chapters/12 and advanced/12). Three small,
 * independent tools:
 *
 *   PS.paintUi.history(fields, limit) -> { save(), undo(), redo(), canUndo(), canRedo() }
 *     fields: function returning the array of Float32Arrays that make up the
 *             painting. Call save() right before anything that changes it.
 *
 *   PS.paintUi.brushRing(canvas, radius)
 *     Draws the outline of the brush under the pointer. radius() returns the
 *     radius as a fraction of the canvas width.
 *
 *   PS.paintUi.shortcuts(demoEl, map)
 *     map: { 'ctrl+z': fn, '[': fn, ' ': fn, ... }. Active only while the
 *     pointer is over the demo or the focus is inside it, so that Space and
 *     friends keep their normal meaning on the rest of the page.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS && PS.grid, 'core.js + grid.js must load before paint_ui.js');

  const U = (PS.paintUi = {});

  // ---------------------------------------------------------------------------
  // History. A fluid sim cannot be run backwards, so undo means restoring a
  // snapshot of every field. Most fields are empty most of the time (six unused
  // pigments out of eight); those are remembered as `null` and cost nothing.
  // ---------------------------------------------------------------------------

  U.history = function (fields, limit) {
    const past = [], future = [];
    const max = limit || 15;

    function snapshot() {
      return fields().map(function (f) {
        for (let i = 0; i < f.length; i++) if (f[i] !== 0) return f.slice();
        return null;
      });
    }
    function restore(shot) {
      fields().forEach(function (f, i) { if (shot[i]) f.set(shot[i]); else f.fill(0); });
    }
    function travel(from, to) {
      if (from.length === 0) return false;
      to.push(snapshot());
      restore(from.pop());
      return true;
    }
    return {
      save: function () {
        past.push(snapshot());
        if (past.length > max) past.shift();
        future.length = 0;                 // a new action ends the redo branch
      },
      undo: function () { return travel(past, future); },
      redo: function () { return travel(future, past); },
      canUndo: function () { return past.length > 0; },
      canRedo: function () { return future.length > 0; }
    };
  };

  // ---------------------------------------------------------------------------
  // Brush ring. A plain element laid over the canvas, so moving it costs no
  // canvas redraw and it never ends up in a saved picture.
  // ---------------------------------------------------------------------------

  U.brushRing = function (canvas, radius) {
    const ring = document.createElement('div');
    ring.className = 'brush-ring';
    ring.hidden = true;
    canvas.parentNode.insertBefore(ring, canvas.nextSibling);

    canvas.addEventListener('pointermove', function (e) {
      const box = canvas.getBoundingClientRect();
      const size = 2 * radius() * box.width;
      ring.style.width = ring.style.height = size + 'px';
      // Canvas and ring share an offset parent, so offsets line them up.
      ring.style.transform = 'translate('
        + (canvas.offsetLeft + e.clientX - box.left - size / 2) + 'px,'
        + (canvas.offsetTop + e.clientY - box.top - size / 2) + 'px)';
      // A finger hides the ring anyway, and there is no hover to update it.
      ring.hidden = e.pointerType === 'touch';
    });
    canvas.addEventListener('pointerleave', function () { ring.hidden = true; });
  };

  // ---------------------------------------------------------------------------
  // Shortcuts.
  // ---------------------------------------------------------------------------

  U.shortcuts = function (demoEl, map) {
    let hovering = false;
    demoEl.addEventListener('pointerenter', function () { hovering = true; });
    demoEl.addEventListener('pointerleave', function () { hovering = false; });

    document.addEventListener('keydown', function (e) {
      const focus = document.activeElement;
      const inside = demoEl.contains(focus);
      if (!hovering && !inside) return;
      // Leave keys alone where they already mean something: typing in a menu,
      // or Space / Enter on a focused button.
      if (inside && /^(SELECT|TEXTAREA)$/.test(focus.tagName)) return;
      if (inside && e.key === ' ' && /^(BUTTON|SUMMARY|INPUT)$/.test(focus.tagName)) return;

      const mod = e.ctrlKey || e.metaKey;
      if (e.altKey) return;
      const key = (mod ? 'ctrl+' : '') + (mod && e.shiftKey ? 'shift+' : '') + e.key.toLowerCase();
      const action = map[key];
      if (!action) return;
      e.preventDefault();
      action();
    });
  };

})();
