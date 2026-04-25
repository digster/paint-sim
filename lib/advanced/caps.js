/* =============================================================================
 * lib/advanced/caps.js — backend capability detection.
 *
 * The advanced track wants WebGPU compute but is willing to fall back to
 * WebGL2 fragment shaders. This module probes both at startup and exposes:
 *
 *   PS.advanced.backend          'webgpu' | 'webgl2' | 'none'
 *   PS.advanced.detail           short string explaining the choice
 *   PS.advanced.selectBackend()  returns a Promise<{name, gpu?, gl?, canvas?}>
 *   PS.advanced.banner(parent)   inserts a small visible banner showing
 *                                which backend is active and why.
 *
 * The probe is async because navigator.gpu.requestAdapter() is async.
 * We cache the result on first call so chapters don't repeat the probe.
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before advanced/caps.js');

  PS.advanced = PS.advanced || {};
  const A = PS.advanced;

  let cached = null;

  // Probe both backends. Returns the highest-tier one available.
  A.selectBackend = async function () {
    if (cached) return cached;
    let webgpuOk = false, webgpuReason = '';
    if (navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) {
          const device = await adapter.requestDevice();
          if (device) {
            webgpuOk = true;
            cached = {
              name: 'webgpu',
              detail: 'WebGPU compute (' + (adapter.info && adapter.info.vendor || 'GPU') + ')',
              adapter: adapter,
              device: device
            };
            A.backend = 'webgpu';
            A.detail = cached.detail;
            return cached;
          } else {
            webgpuReason = 'requestDevice returned null';
          }
        } else {
          webgpuReason = 'no adapter available';
        }
      } catch (e) {
        webgpuReason = e.message || String(e);
      }
    } else {
      webgpuReason = 'navigator.gpu missing (browser does not expose WebGPU under file:// or feature is off)';
    }

    // WebGL2 fallback. We need a temporary canvas because we don't know
    // which one the chapter will use yet; we just verify that getContext
    // returns a WebGL2 context.
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2');
    if (gl) {
      cached = {
        name: 'webgl2',
        detail: 'WebGL2 fragment shaders (WebGPU unavailable: ' + webgpuReason + ')'
      };
      A.backend = 'webgl2';
      A.detail = cached.detail;
      return cached;
    }

    cached = {
      name: 'none',
      detail: 'No compatible GPU API: WebGPU ' + webgpuReason + '; WebGL2 also unavailable.'
    };
    A.backend = 'none';
    A.detail = cached.detail;
    return cached;
  };

  // Render a small banner inside a parent element. Colour-coded by backend.
  A.banner = function (parentEl, info) {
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
    parentEl.appendChild(wrap);
    return wrap;
  };

})();
