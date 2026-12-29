/* =============================================================================
 * lib/png16.js — write 16-bit-per-channel PNG files.
 *
 * canvas.toBlob() can only write 8 bits per channel: 256 levels, spread over
 * the whole range. That is enough to look at, but if you brighten a dark wash
 * in an editor you will see bands. 16 bits give 65,536 levels.
 *
 * A PNG is a short signature followed by chunks. We need three of them:
 *
 *   IHDR  size, bit depth, colour type
 *   IDAT  the pixels, compressed with zlib
 *   IEND  nothing, just "done"
 *
 * Each chunk is: length, 4-letter name, data, CRC-32 checksum. The browser's
 * built-in CompressionStream does the zlib part, so no library is needed.
 *
 * Public surface:
 *   PS.png16.supported()                 -> boolean
 *   PS.png16.encode(rgb, w, h)           -> Promise<Uint8Array>
 *     rgb: Uint16Array of length w*h*3, sRGB-encoded, 0..65535
 *   PS.png16.download(bytesOrBlob, name) -- offer the result as a file
 * =========================================================================== */

(function () {
  'use strict';

  const PS = window.PS;
  PS.assert(PS, 'core.js must load before png16.js');

  const P = (PS.png16 = {});

  P.supported = function () { return typeof CompressionStream === 'function'; };

  // Standard CRC-32, one table lookup per byte.
  const CRC = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC[n] = c >>> 0;
  }
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function chunk(name, data) {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  }

  P.encode = async function (rgb, w, h) {
    PS.assert(rgb.length === w * h * 3, 'png16: pixel count does not match the size');

    // Scanlines: one filter byte, then big-endian samples. Filter 2 ("Up")
    // stores the difference to the row above, which compresses far better than
    // raw values because neighbouring rows are similar.
    const stride = w * 6;
    const raw = new Uint8Array((stride + 1) * h);
    const row = new Uint8Array(stride), above = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
      for (let i = 0, s = y * w * 3; i < stride; i += 2, s++) {
        row[i] = rgb[s] >>> 8;
        row[i + 1] = rgb[s] & 0xff;
      }
      const at = y * (stride + 1);
      raw[at] = 2;
      for (let i = 0; i < stride; i++) raw[at + 1 + i] = row[i] - above[i];
      above.set(row);
    }

    const zlib = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
    const idat = new Uint8Array(await new Response(zlib).arrayBuffer());

    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, w);
    view.setUint32(4, h);
    ihdr[8] = 16;                    // bits per sample
    ihdr[9] = 2;                     // colour type 2: RGB, no alpha

    const parts = [
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
      chunk('IHDR', ihdr),
      chunk('sRGB', Uint8Array.of(0)),   // tell viewers how the values are encoded
      chunk('IDAT', idat),
      chunk('IEND', new Uint8Array(0))
    ];
    const out = new Uint8Array(parts.reduce(function (n, p) { return n + p.length; }, 0));
    let at = 0;
    parts.forEach(function (p) { out.set(p, at); at += p.length; });
    return out;
  };

  P.download = function (data, name) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: 'image/png' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Give the browser time to start reading before the URL is revoked.
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  };

})();
