import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeQrFromImageData, decodeQrMatrix } from '../frontend/public/src/utils/qr-decoder.js';
import { encodeQrMatrix, renderQrSvg } from '../frontend/public/src/utils/qr-encoder.js';

describe('Pure-JS QR Code Encoder & Decoder Round-Trip', () => {
  it('encodes and decodes ChatX profile QR URLs accurately across versions', () => {
    const payloads = [
      'chatx://u/9f8a7b6c',
      'https://chatx.app/#/u/a1b2c3d4e5f60718293a4b5c6d7e8f90',
      'https://chatx.example.com/#/u/permanent_qr_token_rahul_1234567890abcdef',
    ];

    for (const payload of payloads) {
      const encoded = encodeQrMatrix(payload);
      const svg = renderQrSvg(payload, 200);
      assert.ok(svg.startsWith('<svg'));

      // Direct matrix decode
      assert.equal(decodeQrMatrix(encoded.matrix), payload);

      // Rasterize matrix to RGBA pixel buffer (with quiet margin) and decode via image pixel decoder
      const scale = 6;
      const margin = 4;
      const totalPx = (encoded.size + margin * 2) * scale;
      const rgba = new Uint8ClampedArray(totalPx * totalPx * 4);
      rgba.fill(255); // white background
      for (let r = 0; r < encoded.size; r++) {
        for (let c = 0; c < encoded.size; c++) {
          if (encoded.matrix[r][c]) {
            for (let dy = 0; dy < scale; dy++) {
              for (let dx = 0; dx < scale; dx++) {
                const px = ((r + margin) * scale + dy) * totalPx + ((c + margin) * scale + dx);
                rgba[px * 4] = 13;
                rgba[px * 4 + 1] = 71;
                rgba[px * 4 + 2] = 161;
                rgba[px * 4 + 3] = 255;
              }
            }
          }
        }
      }
      const decodedFromRgba = decodeQrFromImageData(rgba, totalPx, totalPx);
      assert.equal(decodedFromRgba, payload);
    }
  });
});
