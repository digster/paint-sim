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
 *   PS.controls.swatchRow(container, items, opts)
 *   PS.controls.pigments(container, opts)  -- swatchRow filled with the palette
 *   PS.controls.section(container, title, open) -> element to put controls in
 *
 * Common opts: { label, value, onChange }.
 * Slider-specific:   min, max, step, format(v) -> string for display
 * Select-specific:   options: [{label, value}]
 * SwatchRow-specific: items: [{title, color}], opts: { label, selectedIndex, onPick }
 *
 * Accessibility: every label is tied to its input, so clicking it focuses the
 * input and screen readers announce it. Swatches form one radio group: Tab
 * reaches the selected one, arrow keys move the selection.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before controls.js');

  const C = (PS.controls = {});

  // ---------------------------------------------------------------------------
  // Internal helper: build the .ctrl row with a label and a value display. The
  // label needs the id of the input it belongs to, so ids are handed out here.
  // ---------------------------------------------------------------------------

  let nextId = 0;

  function makeRow(container, labelText, input, showValue) {
    const wrap = document.createElement('div');
    wrap.className = 'ctrl';
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('label');
    label.textContent = labelText;
    input.id = 'ps-ctrl-' + (++nextId);
    label.htmlFor = input.id;
    row.appendChild(label);
    let valueEl = null;
    if (showValue) {
      valueEl = document.createElement('output');
      valueEl.className = 'val';
      valueEl.htmlFor = input.id;
      row.appendChild(valueEl);
    }
    wrap.appendChild(row);
    wrap.appendChild(input);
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

    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    const row = makeRow(container, opts.label, input, true);
    show(value);

    function show(v) {
      row.valueEl.textContent = fmt(v);
      // "12 px" says more than the bare number a range input would announce.
      input.setAttribute('aria-valuetext', fmt(v));
    }
    function commit(v) {
      show(v);
      if (opts.onChange) opts.onChange(v);
    }
    input.addEventListener('input', function () {
      commit(parseFloat(input.value));
    });

    return {
      el: input,
      get: function () { return parseFloat(input.value); },
      // Read back what the input accepted: it clamps to min/max and step.
      set: function (v) { input.value = String(v); commit(parseFloat(input.value)); }
    };
  };

  // ---------------------------------------------------------------------------
  // Colour picker. opts: { label, value: '#rrggbb', onChange }
  // ---------------------------------------------------------------------------

  C.color = function (container, opts) {
    PS.assert(opts && opts.label != null, 'color: opts.label required');
    const value = opts.value || '#888888';
    const input = document.createElement('input');
    input.type = 'color';
    input.value = value;
    makeRow(container, opts.label, input, false);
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
    const sel = document.createElement('select');
    for (let i = 0; i < opts.options.length; i++) {
      const o = opts.options[i];
      const oel = document.createElement('option');
      oel.value = String(o.value);
      oel.textContent = o.label;
      sel.appendChild(oel);
    }
    if (opts.value != null) sel.value = String(opts.value);
    makeRow(container, opts.label, sel, false);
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
    btn.type = 'button';
    btn.textContent = opts.label;
    if (opts.primary) btn.className = 'primary';
    container.appendChild(btn);
    btn.addEventListener('click', function () { if (opts.onClick) opts.onClick(); });
    return { el: btn };
  };

  // ---------------------------------------------------------------------------
  // Section — a collapsible group, for demos with more controls than fit next
  // to the canvas. Returns the element to pass as `container`.
  // ---------------------------------------------------------------------------

  C.section = function (container, title, open) {
    const d = document.createElement('details');
    d.className = 'ctrl-section';
    d.open = !!open;
    const s = document.createElement('summary');
    s.textContent = title;
    const body = document.createElement('div');
    d.appendChild(s);
    d.appendChild(body);
    container.appendChild(d);
    return body;
  };

  // ---------------------------------------------------------------------------
  // Swatch row — pick one colour chip. items: [{title, color}].
  // opts: { label, selectedIndex, onPick(index, item) }
  // ---------------------------------------------------------------------------

  C.swatchRow = function (container, items, opts) {
    opts = opts || {};
    const wrap = document.createElement('div');
    wrap.className = 'ctrl';
    const name = document.createElement('div');
    name.className = 'swatch-name';
    const row = document.createElement('div');
    row.className = 'swatch-row';
    row.setAttribute('role', 'radiogroup');
    row.setAttribute('aria-label', opts.label || 'colour');
    let selected = opts.selectedIndex != null ? opts.selectedIndex : 0;

    const els = items.map(function (it, i) {
      const s = document.createElement('button');
      s.type = 'button';
      s.className = 'swatch';
      s.style.background = it.color;
      s.title = it.title || it.color;
      s.setAttribute('role', 'radio');
      s.setAttribute('aria-label', s.title);
      s.addEventListener('click', function () { pick(i); });
      row.appendChild(s);
      return s;
    });

    // Reflect the selection. Only the selected chip is in the tab order.
    function show() {
      els.forEach(function (el, i) {
        el.classList.toggle('selected', i === selected);
        el.setAttribute('aria-checked', String(i === selected));
        el.tabIndex = i === selected ? 0 : -1;
      });
      // Colour alone cannot tell two blues apart, so spell the name out.
      name.textContent = (opts.label ? opts.label + ': ' : '') + (items[selected].title || '');
    }
    function pick(i) {
      selected = i;
      show();
      if (opts.onPick) opts.onPick(i, items[i]);
    }

    row.addEventListener('keydown', function (e) {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();                                  // do not scroll the page
      pick((selected + step + items.length) % items.length);
      els[selected].focus();
    });

    show();
    wrap.appendChild(name);
    wrap.appendChild(row);
    container.appendChild(wrap);
    return { el: row, get: function () { return selected; }, set: pick };
  };

  // The palette from lib/pigments.js, which must be loaded.
  C.pigments = function (container, opts) {
    return C.swatchRow(container, PS.pigments.LIST.map(function (p) {
      return { title: p.name, color: PS.color.rgbToHex(PS.pigments.swatch(p)) };
    }), Object.assign({ label: 'pigment' }, opts));
  };

})();
