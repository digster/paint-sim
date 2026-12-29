/* =============================================================================
 * lib/source_view.js — read inert <script type="text/plain"> blocks, show
 * their source, and execute them.
 *
 * The pattern is the heart of the chapter format. Demo code lives ONCE inside
 * a script tag with type="text/plain" so the browser doesn't execute it
 * automatically. We:
 *   1. read the textContent
 *   2. render it as a syntax-highlighted <pre><code> panel
 *   3. compile it via `new Function('ctx', source)` and call the function
 *      with a context object the demo can use to wire up the canvas/controls.
 *
 * This way the displayed source and the executing source can never disagree.
 *
 * Public surface:
 *   PS.sourceView.mount({
 *     scriptId,     // id of the inert <script type="text/plain"> block
 *     panelEl,      // .demo-source-panel element to render the source into
 *     ctx           // object passed to the compiled demo as its only arg
 *   })
 *
 * The demo source receives `ctx` and can do, for example:
 *   ctx.controls.slider(ctx.controlsEl, {...});
 *   const c = ctx.canvas; const cx = c.getContext('2d');
 *   ...
 *
 * The highlighter is intentionally tiny — it handles strings, numbers,
 * comments, a fixed keyword set, and call-position identifiers. It is good
 * enough for the demos we ship and predictable enough to debug if a token
 * looks wrong.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before source_view.js');

  const SV = (PS.sourceView = {});

  // ---------------------------------------------------------------------------
  // Tiny syntax highlighter — emits <span class="tok-*"> spans matching the
  // CSS classes in demo.css. We tokenise in a single pass with a few regex
  // probes; we DON'T attempt a real parser. Edge cases (regex literals,
  // template strings) might mis-highlight; the lib code doesn't use those in
  // demos so it's a non-issue in practice.
  // ---------------------------------------------------------------------------

  const KEYWORDS = new Set((
    'var let const function return if else for while do break continue ' +
    'new typeof instanceof in of switch case default null undefined true ' +
    'false this throw try catch finally async await void delete'
  ).split(' '));

  function escapeHtml(s) {
    return s.replace(/[&<>"]/g, function (c) {
      return c === '&' ? '&amp;' :
             c === '<' ? '&lt;' :
             c === '>' ? '&gt;' :
             c === '"' ? '&quot;' : c;
    });
  }

  function highlight(src) {
    // We walk the string and consume the longest matching token at each
    // position, emitting either a typed span or a raw character.
    let i = 0;
    const n = src.length;
    let out = '';
    while (i < n) {
      const c = src[i];
      // Line comment
      if (c === '/' && src[i + 1] === '/') {
        const end = src.indexOf('\n', i);
        const stop = end === -1 ? n : end;
        out += '<span class="tok-com">' + escapeHtml(src.slice(i, stop)) + '</span>';
        i = stop;
        continue;
      }
      // Block comment
      if (c === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        const stop = end === -1 ? n : end + 2;
        out += '<span class="tok-com">' + escapeHtml(src.slice(i, stop)) + '</span>';
        i = stop;
        continue;
      }
      // String (single or double quoted, with simple escape handling)
      if (c === '"' || c === '\'' || c === '`') {
        const quote = c;
        let j = i + 1;
        while (j < n) {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === quote) { j++; break; }
          j++;
        }
        out += '<span class="tok-str">' + escapeHtml(src.slice(i, j)) + '</span>';
        i = j;
        continue;
      }
      // Number
      if (c >= '0' && c <= '9') {
        // Hex, or decimal with an optional exponent. The sign belongs to the
        // number only right after "e", or "5-a" would swallow the minus.
        const num = /^(?:0[xX][0-9a-fA-F_]+|[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][+-]?[0-9]+)?)/.exec(src.slice(i, i + 40));
        const j = i + num[0].length;
        out += '<span class="tok-num">' + escapeHtml(src.slice(i, j)) + '</span>';
        i = j;
        continue;
      }
      // Identifier / keyword
      if (/[A-Za-z_$]/.test(c)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
        const word = src.slice(i, j);
        if (KEYWORDS.has(word)) {
          out += '<span class="tok-kw">' + word + '</span>';
        } else if (src[j] === '(') {
          out += '<span class="tok-fn">' + escapeHtml(word) + '</span>';
        } else {
          out += escapeHtml(word);
        }
        i = j;
        continue;
      }
      // Default: emit one character escaped.
      out += escapeHtml(c);
      i++;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Source-fetch helper: returns the textContent of the script block,
  // de-indented so the leading whitespace from the HTML doesn't show in the
  // panel. We strip a common-leading-whitespace prefix from every non-empty
  // line.
  // ---------------------------------------------------------------------------

  function readSource(scriptId) {
    const el = document.getElementById(scriptId);
    PS.assert(el, 'sourceView: no element with id ' + scriptId);
    let s = el.textContent || '';
    // Trim leading blank lines, keep trailing newline as-is.
    s = s.replace(/^\s*\n/, '').replace(/\s+$/, '\n');
    // Find the minimum indent among non-empty lines and strip it.
    const lines = s.split('\n');
    let min = Infinity;
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (ln.trim() === '') continue;
      const m = ln.match(/^[ \t]*/)[0].length;
      if (m < min) min = m;
    }
    if (min === Infinity) min = 0;
    return lines.map(function (ln) { return ln.slice(min); }).join('\n');
  }

  // ---------------------------------------------------------------------------
  // Public mount() — render the source into panelEl and compile-and-run.
  // The compiled function receives `ctx` as its only argument, so all
  // state lives in that object (no globals leak into the demo from us).
  //
  // Errors during compile or first call are caught and printed into the panel
  // with a red "[error]" marker. The error is also logged to the console so
  // the stack trace is available. Demos that start asynchronously (WebGPU) return
  // their promise, so a late failure is reported the same way.
  // ---------------------------------------------------------------------------

  SV.mount = function (opts) {
    PS.assert(opts && opts.scriptId && opts.panelEl, 'sourceView.mount: scriptId and panelEl required');
    const src = readSource(opts.scriptId);
    const html = highlight(src);

    // Folded by default: a demo's source can be 300 lines long, and the
    // explanation continues below it.
    const details = document.createElement('details');
    const header = document.createElement('summary');
    header.className = 'demo-source-panel-header';
    header.textContent = 'Source — the exact code running above ('
      + (src.split('\n').length - 1) + ' lines)';
    const pre = document.createElement('pre');
    pre.tabIndex = 0;                     // lets the keyboard scroll it sideways
    const code = document.createElement('code');
    code.innerHTML = html;
    pre.appendChild(code);
    details.appendChild(header);
    details.appendChild(pre);
    opts.panelEl.appendChild(details);

    function fail(kind, e) {
      console.error('sourceView: ' + kind + ' error', e);
      header.textContent = '[' + kind + ' error] ' + e.message;
      header.style.color = '#e58181';
      return null;
    }

    let fn;
    try {
      fn = new Function('ctx', src);
    } catch (e) {
      return fail('compile', e);
    }
    try {
      const result = fn(opts.ctx);
      if (result && typeof result.catch === 'function') {
        result.catch(function (e) { fail('runtime', e); });
      }
      return result;
    } catch (e) {
      return fail('runtime', e);
    }
  };

})();
