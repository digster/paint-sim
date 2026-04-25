/* =============================================================================
 * lib/controls.js — DOM helpers for chapter demos.
 *
 * Builds slider / colour / toggle / select / button widgets inside a passed
 * container element, with the layout that demo.css expects. Each widget
 * factory returns a small object with `.get()` and `.set(v)` so the demo
 * code can drive them programmatically (used by reset buttons, etc.).
 *
 * The DOM is intentionally simple: a `.ctrl` div with a label row and the
 * input. No event delegation, no virtual DOM, no abstraction. You can read
 * the resulting HTML in DevTools and understand it instantly.
 *
 * Public surface:
 *   PS.controls.slider(container, opts)
 *   PS.controls.color(container, opts)
 *   PS.controls.toggle(container, opts)
 *   PS.controls.select(container, opts)
 *   PS.controls.button(container, opts)
 *   PS.controls.swatchRow(container, items, onPick)
 *
 * Common opts: { label, value, onChange }.
 * Slider-specific:   min, max, step, format(v) -> string for display
 * Select-specific:   options: [{label, value}]
 * SwatchRow-specific: items: [{title, color}], selectedIndex
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before controls.js');

  const C = (PS.controls = {});

  // ---------------------------------------------------------------------------
  // Internal helper: build the .ctrl row with a label and a value display.
  // ---------------------------------------------------------------------------

  function makeRow(container, labelText, showValue) {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl';
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('label');
    label.textContent = labelText;
    row.appendChild(label);
    let valueEl = null;
    if (showValue) {
      valueEl = document.createElement('span');
      valueEl.className = 'val';
      row.appendChild(valueEl);
    }
    wrap.appendChild(row);
    container.appendChild(wrap);
    return { wrap: wrap, label: label, valueEl: valueEl };
  }

  // ---------------------------------------------------------------------------
  // Slider. opts: { label, min, max, step, value, onChange, format }
  // ---------------------------------------------------------------------------

  C.slider = function (container, opts) {
    PS.assert(opts && opts.label != null, 'slider: opts.label required');
    const min = opts.min != null ? opts.min : 0;
    const max = opts.max != null ? opts.max : 1;
    const step = opts.step != null ? opts.step : (max - min) / 100;
    const value = opts.value != null ? opts.value : (min + max) * 0.5;
    const fmt = opts.format || function (v) { return Number(v).toFixed(2); };

    const row = makeRow(container, opts.label, true);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    row.wrap.appendChild(input);
    row.valueEl.textContent = fmt(value);

    function commit(v) {
      row.valueEl.textContent = fmt(v);
      if (opts.onChange) opts.onChange(v);
    }
    input.addEventListener('input', function () {
      commit(parseFloat(input.value));
    });

    return {
      el: input,
      get: function () { return parseFloat(input.value); },
      set: function (v) { input.value = String(v); commit(v); }
    };
  };

  // ---------------------------------------------------------------------------
  // Colour picker. opts: { label, value: '#rrggbb', onChange }
  // ---------------------------------------------------------------------------

  C.color = function (container, opts) {
    PS.assert(opts && opts.label != null, 'color: opts.label required');
    const value = opts.value || '#888888';
    const row = makeRow(container, opts.label, false);
    const input = document.createElement('input');
    input.type = 'color';
    input.value = value;
    row.wrap.appendChild(input);
    input.addEventListener('input', function () {
      if (opts.onChange) opts.onChange(input.value);
    });
    return {
      el: input,
      get: function () { return input.value; },
      set: function (v) { input.value = v; if (opts.onChange) opts.onChange(v); }
    };
  };

  // ---------------------------------------------------------------------------
  // Toggle (checkbox). opts: { label, value, onChange }
  // ---------------------------------------------------------------------------

  C.toggle = function (container, opts) {
    PS.assert(opts && opts.label != null, 'toggle: opts.label required');
    const wrap = document.createElement('div');
    wrap.className = 'ctrl';
    const lbl = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!opts.value;
    lbl.appendChild(input);
    lbl.appendChild(document.createTextNode(' ' + opts.label));
    wrap.appendChild(lbl);
    container.appendChild(wrap);
    input.addEventListener('change', function () {
      if (opts.onChange) opts.onChange(input.checked);
    });
    return {
      el: input,
      get: function () { return input.checked; },
      set: function (v) { input.checked = !!v; if (opts.onChange) opts.onChange(input.checked); }
    };
  };

  // ---------------------------------------------------------------------------
  // Select. opts: { label, options: [{label, value}], value, onChange }
  // ---------------------------------------------------------------------------

  C.select = function (container, opts) {
    PS.assert(opts && opts.label != null && Array.isArray(opts.options), 'select: opts.label and opts.options required');
    const row = makeRow(container, opts.label, false);
    const sel = document.createElement('select');
    for (let i = 0; i < opts.options.length; i++) {
      const o = opts.options[i];
      const oel = document.createElement('option');
      oel.value = String(o.value);
      oel.textContent = o.label;
      sel.appendChild(oel);
    }
    if (opts.value != null) sel.value = String(opts.value);
    row.wrap.appendChild(sel);
    sel.addEventListener('change', function () {
      if (opts.onChange) opts.onChange(sel.value);
    });
    return {
      el: sel,
      get: function () { return sel.value; },
      set: function (v) { sel.value = String(v); if (opts.onChange) opts.onChange(sel.value); }
    };
  };

  // ---------------------------------------------------------------------------
  // Button. opts: { label, primary, onClick }
  // ---------------------------------------------------------------------------

  C.button = function (container, opts) {
    PS.assert(opts && opts.label != null, 'button: opts.label required');
    const btn = document.createElement('button');
    btn.textContent = opts.label;
    if (opts.primary) btn.className = 'primary';
    container.appendChild(btn);
    btn.addEventListener('click', function () { if (opts.onClick) opts.onClick(); });
    return { el: btn };
  };

  // ---------------------------------------------------------------------------
  // Swatch row — clickable colour chips. items: [{title, color}].
  // Used in chapters that pick from the pigment palette.
  // ---------------------------------------------------------------------------

  C.swatchRow = function (container, items, opts) {
    const row = document.createElement('div');
    row.className = 'swatch-row';
    let selected = (opts && opts.selectedIndex) != null ? opts.selectedIndex : 0;
    const els = [];
    items.forEach(function (it, i) {
      const s = document.createElement('div');
      s.className = 'swatch' + (i === selected ? ' selected' : '');
      s.style.background = it.color;
      if (it.title) s.title = it.title;
      s.addEventListener('click', function () {
        for (let j = 0; j < els.length; j++) els[j].classList.toggle('selected', j === i);
        selected = i;
        if (opts && opts.onPick) opts.onPick(i, it);
      });
      els.push(s);
      row.appendChild(s);
    });
    container.appendChild(row);
    return {
      el: row,
      get: function () { return selected; },
      set: function (i) { els[selected].classList.remove('selected'); selected = i; els[i].classList.add('selected'); }
    };
  };

})();
