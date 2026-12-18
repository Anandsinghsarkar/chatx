import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'frontend', 'public');
const ANDROID_RES_DIR = path.join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'res');
const ANDROID_WWW_DIR = path.join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'assets', 'www');
const ANDROID_GOOGLE_SERVICES_SRC = path.join(ROOT_DIR, 'mobile', 'capacitor', 'google-services.json');
const ANDROID_GOOGLE_SERVICES_DEST = path.join(ROOT_DIR, 'mobile', 'android', 'app', 'google-services.json');
const ELECTRON_WWW_DIR = path.join(ROOT_DIR, 'desktop', 'electron', 'www');
const ELECTRON_ICON_DIR = path.join(ROOT_DIR, 'desktop', 'electron', 'icons');
const ANDROID_RELEASE_APK_SRC = path.join(ROOT_DIR, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const ANDROID_DEBUG_APK_SRC = path.join(ROOT_DIR, 'mobile', 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const WEB_APK_DOWNLOAD_DEST = path.join(PUBLIC_DIR, 'downloads', 'ChatX-Android.apk');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePngRgba(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay || 1;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function renderChatxIconPng(size, { round = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const sub = 3;
  const subCount = sub * sub;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < sub; sy += 1) {
        for (let sx = 0; sx < sub; sx += 1) {
          const u = (x + (sx + 0.5) / sub) / size;
          const v = (y + (sy + 0.5) / sub) / size;

          const outerDist = round
            ? Math.hypot(u - 0.5, v - 0.5) - 0.47
            : sdRoundedBox(u, v, 0.5, 0.5, 0.47, 0.47, 0.22);

          if (outerDist > 0) {
            continue;
          }

          // Background gradient #1E88E5 -> #0D47A1
          const t = Math.max(0, Math.min(1, (u + v) * 0.5));
          let r = 30 + (13 - 30) * t;
          let g = 136 + (71 - 136) * t;
          let b = 229 + (161 - 229) * t;

          const bubbleBox = sdRoundedBox(u, v, 0.5, 0.46, 0.285, 0.235, 0.115) <= 0;
          const inTail = pointInTriangle(u, v, 0.28, 0.61, 0.44, 0.67, 0.24, 0.775);

          if (bubbleBox || inTail) {
            r = 255;
            g = 255;
            b = 255;

            const dX1 = sdSegment(u, v, 0.375, 0.355, 0.625, 0.565) - 0.044;
            const dX2 = sdSegment(u, v, 0.625, 0.355, 0.375, 0.565) - 0.044;
            if (dX1 <= 0 || dX2 <= 0) {
              // #1565C0
              r = 21;
              g = 101;
              b = 192;
            }
          }

          accR += r;
          accG += g;
          accB += b;
          accA += 255;
        }
      }

      const idx = (y * size + x) * 4;
      if (accA > 0) {
        const samples = accA / 255;
        rgba[idx] = Math.round(accR / samples);
        rgba[idx + 1] = Math.round(accG / samples);
        rgba[idx + 2] = Math.round(accB / samples);
        rgba[idx + 3] = Math.round(accA / subCount);
      } else {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      }
    }
  }

  return encodePngRgba(size, size, rgba);
}

function writeFileEnsuringDir(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function mirrorDirectory(srcDir, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === 'downloads' || entry.name === '.assetsignore' || entry.name === 'portal.html') continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      mirrorDirectory(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function main() {
  writeFileEnsuringDir(path.join(PUBLIC_DIR, 'icons', 'icon-192.png'), renderChatxIconPng(192));
  writeFileEnsuringDir(path.join(PUBLIC_DIR, 'icons', 'icon-512.png'), renderChatxIconPng(512));
  writeFileEnsuringDir(path.join(ELECTRON_ICON_DIR, 'icon-256.png'), renderChatxIconPng(256));

  const androidDensities = [
    ['mipmap-mdpi', 48],
    ['mipmap-hdpi', 72],
    ['mipmap-xhdpi', 96],
    ['mipmap-xxhdpi', 144],
    ['mipmap-xxxhdpi', 192],
  ];

  for (const [folder, size] of androidDensities) {
    writeFileEnsuringDir(path.join(ANDROID_RES_DIR, folder, 'ic_launcher.png'), renderChatxIconPng(size));
    writeFileEnsuringDir(path.join(ANDROID_RES_DIR, folder, 'ic_launcher_round.png'), renderChatxIconPng(size, { round: true }));
  }

  const apkSrc = fs.existsSync(ANDROID_RELEASE_APK_SRC)
    ? ANDROID_RELEASE_APK_SRC
    : fs.existsSync(ANDROID_DEBUG_APK_SRC)
      ? ANDROID_DEBUG_APK_SRC
      : null;
  if (apkSrc) {
    writeFileEnsuringDir(WEB_APK_DOWNLOAD_DEST, fs.readFileSync(apkSrc));
  }

  mirrorDirectory(PUBLIC_DIR, ANDROID_WWW_DIR);
  mirrorDirectory(PUBLIC_DIR, ELECTRON_WWW_DIR);

  if (fs.existsSync(ANDROID_GOOGLE_SERVICES_SRC)) {
    writeFileEnsuringDir(ANDROID_GOOGLE_SERVICES_DEST, fs.readFileSync(ANDROID_GOOGLE_SERVICES_SRC));
  }

  console.log(JSON.stringify({
    ok: true,
    iconsGenerated: [
      'frontend/public/icons/icon-192.png',
      'frontend/public/icons/icon-512.png',
      'desktop/electron/icons/icon-256.png',
      'mobile/android/app/src/main/res/mipmap-*/ic_launcher*.png',
    ],
    syncedWwwDirs: [
      'mobile/android/app/src/main/assets/www',
      'desktop/electron/www',
    ],
    apkPublishedToWeb: fs.existsSync(WEB_APK_DOWNLOAD_DEST),
    googleServicesCopied: fs.existsSync(ANDROID_GOOGLE_SERVICES_DEST),
  }, null, 2));
}

main();
