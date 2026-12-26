#!/usr/bin/env node
/**
 * Generates crisp, 4x4 supersampled monochrome PNG icons for Adobe Premiere Pro CEP
 * panel tabs (23x23 dark/light/rollover) and a 128x128 documentation mark, using the
 * exact 45-degree Swiss geometric Asset Deck symbol in pure Node.js (zero dependencies).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const OUT_DIR = path.join(process.cwd(), "assets", "icons");
fs.mkdirSync(OUT_DIR, { recursive: true });

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Exact 3-polygon 45-degree Swiss geometric symbol in [0..100] coordinate space
const SYMBOL_POLYGONS = [
  [[38, 0], [62, 0], [100, 38], [69, 38], [50, 19], [31, 38], [0, 38]],
  [[19, 50], [100, 50], [81, 69], [0, 69]],
  [[19, 81], [100, 81], [81, 100], [0, 100]]
];

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInSymbol(gx, gy) {
  if (gx < 0 || gx > 100 || gy < 0 || gy > 100) return false;
  for (let i = 0; i < SYMBOL_POLYGONS.length; i++) {
    if (pointInPolygon(gx, gy, SYMBOL_POLYGONS[i])) return true;
  }
  return false;
}

function blendOver(dst, idx, r, g, b, a) {
  const sa = a / 255;
  const da = dst[idx + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 0) return;
  dst[idx] = Math.round((r * sa + dst[idx] * da * (1 - sa)) / oa);
  dst[idx + 1] = Math.round((g * sa + dst[idx + 1] * da * (1 - sa)) / oa);
  dst[idx + 2] = Math.round((b * sa + dst[idx + 2] * da * (1 - sa)) / oa);
  dst[idx + 3] = Math.round(oa * 255);
}

function renderMark(size, palette) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4;
  const pad = palette.pad ?? 0.14;
  const span = 1 - pad * 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const sample = [0, 0, 0, 0];

          if (palette.bg) {
            const dBg = sdRoundedBox(u, v, 0.5, 0.5, 0.46, 0.46, 0.21);
            if (dBg <= 0) {
              blendOver(sample, 0, palette.bg[0], palette.bg[1], palette.bg[2], 255);
            }
          }

          const gx = ((u - pad) / span) * 100;
          const gy = ((v - pad) / span) * 100;
          if (pointInSymbol(gx, gy)) {
            blendOver(sample, 0, palette.fg[0], palette.fg[1], palette.fg[2], palette.fg[3]);
          }

          const w = sample[3] / 255;
          accR += sample[0] * w;
          accG += sample[1] * w;
          accB += sample[2] * w;
          accA += sample[3];
        }
      }

      const n = ss * ss;
      const outA = accA / n;
      const idx = (y * size + x) * 4;
      if (outA > 0) {
        const norm = outA / 255;
        rgba[idx] = Math.min(255, Math.round(accR / (n * norm)));
        rgba[idx + 1] = Math.min(255, Math.round(accG / (n * norm)));
        rgba[idx + 2] = Math.min(255, Math.round(accB / (n * norm)));
        rgba[idx + 3] = Math.min(255, Math.round(outA));
      }
    }
  }

  return encodePng(size, size, rgba);
}

const SPECS = [
  { file: "icon-dark.png", size: 23, palette: { fg: [224, 226, 232, 235], pad: 0.14 } },
  { file: "icon-dark-rollover.png", size: 23, palette: { fg: [255, 255, 255, 255], pad: 0.14 } },
  { file: "icon-light.png", size: 23, palette: { fg: [34, 36, 42, 230], pad: 0.14 } },
  { file: "icon-light-rollover.png", size: 23, palette: { fg: [10, 12, 16, 255], pad: 0.14 } },
  { file: "logo-128.png", size: 128, palette: { bg: [14, 15, 18, 255], fg: [255, 255, 255, 255], pad: 0.24 } }
];

for (const spec of SPECS) {
  const buf = renderMark(spec.size, spec.palette);
  fs.writeFileSync(path.join(OUT_DIR, spec.file), buf);
}

console.log(`Generated ${SPECS.length} monochrome icons in assets/icons/.`);
