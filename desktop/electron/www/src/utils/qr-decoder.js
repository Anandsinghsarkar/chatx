/**
 * QR Scanner & Image Decoder:
 *  - Uses native BarcodeDetector API for camera streams and arbitrary images when available.
 *  - Includes a pure-JS matrix QR decoder fallback (finder detection -> grid sampling ->
 *    unmask -> byte extraction) so gallery QR PNGs decode reliably across all browsers and tests.
 */

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r, _c) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

const VERSION_M_META = {
  21: { version: 1, totalData: 16, blocks: [[1, 16]], align: [] },
  25: { version: 2, totalData: 28, blocks: [[1, 28]], align: [6, 18] },
  29: { version: 3, totalData: 44, blocks: [[1, 44]], align: [6, 22] },
  33: { version: 4, totalData: 64, blocks: [[2, 32]], align: [6, 26] },
  37: { version: 5, totalData: 86, blocks: [[2, 43]], align: [6, 30] },
  41: { version: 6, totalData: 108, blocks: [[4, 27]], align: [6, 34] },
  45: { version: 7, totalData: 124, blocks: [[4, 31]], align: [6, 22, 38] },
  49: { version: 8, totalData: 154, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
};

/**
 * Decodes a 2D binary matrix (`0 | 1`, size 21..49) encoded by ISO 18004 QR Level M Byte Mode.
 */
export function decodeQrMatrix(matrix) {
  const n = matrix.length;
  const spec = VERSION_M_META[n];
  if (!spec) throw new Error('Unsupported QR matrix size');

  // Read 15-bit format info along top-left
  let rawFormat = 0;
  for (let i = 0; i < 15; i++) {
    let bit;
    if (i < 6) bit = matrix[i][8];
    else if (i < 8) bit = matrix[i + 1][8];
    else bit = matrix[n - 15 + i][8];
    rawFormat |= (bit & 1) << i;
  }
  const unmaskedFmt = rawFormat ^ 0b101010000010010;
  const maskId = (unmaskedFmt >> 10) & 0x07;

  // Build reserved mask map matching encoder
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));
  const markFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r >= 0 && r < n && c >= 0 && c < n) reserved[r][c] = 1;
      }
    }
  };
  markFinder(0, 0);
  markFinder(0, n - 7);
  markFinder(n - 7, 0);
  for (let i = 8; i < n - 8; i++) {
    reserved[6][i] = 1;
    reserved[i][6] = 1;
  }
  for (const r of spec.align) {
    for (const c of spec.align) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= n - 8) || (r >= n - 8 && c <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) reserved[r + dr][c + dc] = 1;
      }
    }
  }
  reserved[n - 8][8] = 1;
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][n - 1 - i] = 1;
    if (i < 7) reserved[n - 1 - i][8] = 1;
  }
  if (spec.version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = (i % 3) + n - 11;
      reserved[a][b] = 1;
      reserved[b][a] = 1;
    }
  }

  const maskFn = MASK_FNS[maskId];
  const bits = [];
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (!reserved[r][c]) {
          const val = matrix[r][c] ^ (maskFn(r, c) ? 1 : 0);
          bits.push(val);
        }
      }
    }
    upward = !upward;
  }

  // Reconstruct interleaved codewords
  const allCw = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let cw = 0;
    for (let b = 0; b < 8; b++) cw = (cw << 1) | bits[i + b];
    allCw.push(cw);
  }

  // De-interleave data blocks
  const blockSlices = [];
  for (const [count, len] of spec.blocks) {
    for (let i = 0; i < count; i++) blockSlices.push(new Array(len));
  }
  const maxLen = Math.max(...blockSlices.map((b) => b.length));
  let idx = 0;
  for (let pos = 0; pos < maxLen; pos++) {
    for (const blk of blockSlices) {
      if (pos < blk.length) blk[pos] = allCw[idx++];
    }
  }

  const dataStreamBits = [];
  for (const blk of blockSlices) {
    for (const cw of blk) {
      for (let b = 7; b >= 0; b--) dataStreamBits.push((cw >> b) & 1);
    }
  }

  const readBits = (offset, len) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = (v << 1) | dataStreamBits[offset + i];
    return v;
  };

  const mode = readBits(0, 4);
  if (mode !== 0b0100) throw new Error('Only Byte-mode QR codes are supported by fallback decoder');
  const len = readBits(4, 8);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = readBits(12 + i * 8, 8);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Extracts a QR matrix from axis-aligned grayscale/RGBA image data (e.g. gallery QR PNGs).
 */
export function decodeQrFromImageData(rgba, width, height) {
  // Convert to binary luminance map
  const lum = new Uint8Array(width * height);
  let minL = 255;
  let maxL = 0;
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const g = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
    lum[i] = g;
    if (g < minL) minL = g;
    if (g > maxL) maxL = g;
  }
  const thresh = (minL + maxL) >> 1;
  const isDark = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    return lum[y * width + x] < thresh;
  };

  // Find bounding box of dark pixels
  let top = height;
  let left = width;
  let bottom = -1;
  let right = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isDark(x, y)) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  if (bottom <= top || right <= left) throw new Error('No QR code detected in image.');

  const qrWidthPx = right - left + 1;
  const qrHeightPx = bottom - top + 1;

  // Estimate module width from top-left finder pattern first horizontal dark run (7 modules wide!)
  let runEnd = left;
  while (runEnd <= right && isDark(runEnd, top + 1)) runEnd++;
  const finderWidthPx = runEnd - left;
  const estModulePx = finderWidthPx / 7;
  if (estModulePx < 1) throw new Error('Unable to measure QR module size.');

  const estModules = Math.round(qrWidthPx / estModulePx);
  // Snap to nearest valid QR size (21, 25, 29, ..., 49)
  let bestSize = 21;
  let bestDiff = Infinity;
  for (const s of Object.keys(VERSION_M_META).map(Number)) {
    const d = Math.abs(s - estModules);
    if (d < bestDiff) {
      bestDiff = d;
      bestSize = s;
    }
  }

  const modW = qrWidthPx / bestSize;
  const modH = qrHeightPx / bestSize;
  const matrix = Array.from({ length: bestSize }, () => new Int8Array(bestSize));
  for (let r = 0; r < bestSize; r++) {
    for (let c = 0; c < bestSize; c++) {
      const cx = Math.floor(left + (c + 0.5) * modW);
      const cy = Math.floor(top + (r + 0.5) * modH);
      matrix[r][c] = isDark(cx, cy) ? 1 : 0;
    }
  }

  return decodeQrMatrix(matrix);
}

/**
 * Decodes a QR image File/Blob in the browser (BarcodeDetector first, then pure-JS fallback).
 */
export async function decodeQrFromImageFile(file) {
  if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
    try {
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      const bitmap = await createImageBitmap(file);
      const results = await detector.detect(bitmap);
      bitmap.close?.();
      if (results && results.length > 0 && results[0].rawValue) {
        return results[0].rawValue;
      }
    } catch {
      // Fallback below
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return decodeQrFromImageData(data.data, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(url);
  }
}
