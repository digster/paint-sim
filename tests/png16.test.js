'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { load } = require('./helpers/load');
const PS = load(['lib/core.js', 'lib/png16.js']);

test('a 16-bit PNG decodes to exactly the samples that went in', async () => {
  const w = 5, h = 4, rgb = Uint16Array.from({ length: w * h * 3 }, (_, i) => (i * 7919) & 0xffff);
  const png = Buffer.from(await PS.png16.encode(rgb, w, h));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  const chunks = {};
  for (let at = 8; at < png.length;) {
    const len = png.readUInt32BE(at), name = png.toString('latin1', at + 4, at + 8);
    assert.equal(png.readUInt32BE(at + 8 + len), zlib.crc32(png.subarray(at + 4, at + 8 + len)), `${name} checksum`);
    chunks[name] = png.subarray(at + 8, at + 8 + len);
    at += 12 + len;
  }
  assert.deepEqual([chunks.IHDR.readUInt32BE(0), chunks.IHDR.readUInt32BE(4), chunks.IHDR[8], chunks.IHDR[9]], [w, h, 16, 2]);
  const raw = zlib.inflateSync(chunks.IDAT), stride = w * 6, prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    assert.equal(raw[y * (stride + 1)], 2);
    for (let i = 0; i < stride; i++) prev[i] = (raw[y * (stride + 1) + 1 + i] + prev[i]) & 0xff;
    for (let s = 0; s < w * 3; s++) assert.equal(prev.readUInt16BE(2 * s), rgb[y * w * 3 + s]);
  }
});

test('a wrong pixel count is rejected', async () => {
  await assert.rejects(PS.png16.encode(new Uint16Array(5), 2, 2), /pixel count/);
});
