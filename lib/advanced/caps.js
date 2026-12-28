/* =============================================================================
 * lib/advanced/caps.js — backend capability detection.
 *
 * The advanced track wants WebGPU compute but is willing to fall back to
 * WebGL2 fragment shaders. This module probes both at startup and exposes:
 *
 *   PS.advanced.backend          'webgpu' | 'webgl2' | 'none'
 *   PS.advanced.detail           short string explaining the choice
 *   PS.advanced.selectBackend()  returns a Promise<{name, detail, adapter?, device?}>
 *   PS.advanced.banner(parent, info, runsOn)
 *                                inserts a small visible banner. Without
 *                                `runsOn` it reports what the browser offers.
 *                                With it, it says what THIS demo uses, which
 *                                is not always the best thing available.
 *
 * The probe is async because navigator.gpu.requestAdapter() is async. We cache
 * the PROMISE, not the result: a page usually asks twice right away (banner and
 * demo), before the first answer is in, and would otherwise open two devices.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before advanced/caps.js');

  PS.advanced = PS.advanced || {};
  const A = PS.advanced;

  let pending = null;
  let lastBanner = null;

  A.selectBackend = function () {
    if (!pending) {
      pending = probe().then(function (info) {
        A.backend = info.name;
        A.detail = info.detail;
        return info;
      });
    }
    return pending;
  };

  // Try the backends from best to worst.
  async function probe() {
    let reason;
    if (!navigator.gpu) {
      reason = 'this browser does not expose navigator.gpu here';
    } else {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) {
          const device = await adapter.requestDevice();
          watch(device);
          return {
            name: 'webgpu',
            detail: 'WebGPU compute (' + ((adapter.info && adapter.info.vendor) || 'GPU') + ')',
            adapter: adapter,
            device: device
          };
        }
        reason = 'no adapter available';
      } catch (e) {
        reason = e.message || String(e);
      }
    }
    // Only a check: the chapter creates its own context on its own canvas.
    if (document.createElement('canvas').getContext('webgl2')) {
      return { name: 'webgl2', detail: 'WebGL2 fragment shaders (WebGPU unavailable: ' + reason + ')' };
    }
    return { name: 'none', detail: 'No compatible GPU API (WebGPU: ' + reason + '; WebGL2 also unavailable)' };
  }

  // WebGPU reports most mistakes asynchronously, and a driver reset or a laptop
  // waking up can take the device away entirely. Neither throws, so without
  // these two hooks the demo would just freeze without a word.
  function watch(device) {
    device.addEventListener('uncapturederror', function (e) {
      console.error('[paint-sim] WebGPU error:', e.error.message);
    });
    device.lost.then(function (info) {
      if (info.reason === 'destroyed') return;            // we did it ourselves
      console.error('[paint-sim] WebGPU device lost:', info.message);
      if (lastBanner) lastBanner.textContent = '✗ The GPU device was lost. Reload the page to continue.';
    });
  }

  // Render a small banner inside a parent element. Colour-coded by backend.
  A.banner = function (parentEl, info, runsOn) {
    const wrap = document.createElement('div');
    wrap.style.cssText = [
      'font-family: var(--font-mono)',
      'font-size: 12px',
      'padding: 8px 12px',
      'border-radius: 4px',
      'margin: 0 0 14px 0',
      'border: 1px solid'
    ].join(';');
    if (info.name === 'webgpu') {
      wrap.style.background = 'rgba(43,108,176,0.10)';
      wrap.style.borderColor = 'rgba(43,108,176,0.35)';
      wrap.style.color = '#1f2026';
      wrap.textContent = '✓ ' + info.detail;
    } else if (info.name === 'webgl2') {
      wrap.style.background = 'rgba(184,90,58,0.08)';
      wrap.style.borderColor = 'rgba(184,90,58,0.30)';
      wrap.style.color = '#1f2026';
      wrap.textContent = '↓ ' + info.detail;
    } else {
      wrap.style.background = 'rgba(184,90,58,0.20)';
      wrap.style.borderColor = 'rgba(184,90,58,0.50)';
      wrap.style.color = '#1f2026';
      wrap.textContent = '✗ ' + info.detail;
    }
    if (runsOn) {
      wrap.textContent = 'This demo runs on: ' + runsOn + '. Your browser offers: '
        + { webgpu: 'WebGPU and WebGL2', webgl2: 'WebGL2', none: 'no GPU API' }[info.name] + '.';
    }
    wrap.setAttribute('role', 'status');
    parentEl.appendChild(wrap);
    lastBanner = wrap;
    return wrap;
  };

})();
