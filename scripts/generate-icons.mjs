#!/usr/bin/env node
/**
 * Generates crisp, supersampled PNG icons for Adobe Premiere Pro CEP panel tabs
 * (23x23 dark/light/rollover) and a 128x128 documentation mark, using pure Node.js zlib.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const OUT_DIR = path.join(process.cwd(), "assets", "icons");
fs.mkdirSync(OUT_DIR, { recursive: true });

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0; // filter: None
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

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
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

/**
 * Draws the minimalist Asset Deck geometric mark in normalized [0..1] space:
 * - Main top media card frame with crisp stroke + small emerald playhead bar
 * - Two subtle stacked deck cards peeking cleanly underneath
 */
function renderMark(size, palette) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling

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

          // Optional solid rounded badge background (for 128px logo)
          if (palette.bg) {
            const dBg = sdRoundedBox(u, v, 0.5, 0.5, 0.46, 0.46, 0.14);
            if (dBg <= 0) {
              blendOver(sample, 0, palette.bg[0], palette.bg[1], palette.bg[2], 255);
            }
            const dRim = Math.abs(dBg) - 0.008;
            if (dRim <= 0 && palette.rim) {
              blendOver(sample, 0, palette.rim[0], palette.rim[1], palette.rim[2], palette.rim[3]);
            }
          }

          // Bottom deck layer (subtle third card)
          const dBot = sdRoundedBox(u, v, 0.5, 0.77, 0.27, 0.032, 0.016);
          if (dBot <= 0) {
            blendOver(sample, 0, palette.muted[0], palette.muted[1], palette.muted[2], palette.muted[3]);
          }

          // Middle deck layer
          const dMid = sdRoundedBox(u, v, 0.5, 0.67, 0.33, 0.036, 0.018);
          if (dMid <= 0) {
            blendOver(sample, 0, palette.secondary[0], palette.secondary[1], palette.secondary[2], palette.secondary[3]);
          }

          // Top primary deck card (outlined rounded rect)
          const dTopOuter = sdRoundedBox(u, v, 0.5, 0.39, 0.37, 0.21, 0.065);
          const dTopInner = sdRoundedBox(u, v, 0.5, 0.39, 0.305, 0.145, 0.032);
          if (dTopOuter <= 0 && dTopInner >= 0) {
            blendOver(sample, 0, palette.primary[0], palette.primary[1], palette.primary[2], palette.primary[3]);
          }

          // Minimal waveform bars inside the top card
          const bars = [
            [0.34, 0.045],
            [0.42, 0.082],
            [0.50, 0.062],
            [0.58, 0.092],
            [0.66, 0.048]
          ];
          for (let bi = 0; bi < bars.length; bi++) {
            const [bx, bh] = bars[bi];
            const dBar = sdRoundedBox(u, v, bx, 0.39, 0.02, bh, 0.012);
            if (dBar <= 0) {
              const col = bi === 3 && palette.accent ? palette.accent : palette.primary;
              blendOver(sample, 0, col[0], col[1], col[2], col[3]);
            }
          }

          // Optional small accent dot (top-right inside badge)
          if (palette.dot) {
            const dDot = sdCircle(u, v, 0.79, 0.21, 0.045);
            if (dDot <= 0) {
              blendOver(sample, 0, palette.dot[0], palette.dot[1], palette.dot[2], 255);
            }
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
  {
    file: "icon-dark.png",
    size: 23,
    palette: {
      primary: [226, 228, 233, 240],
      secondary: [180, 184, 192, 185],
      muted: [145, 148, 158, 125],
      accent: [76, 178, 109, 255]
    }
  },
  {
    file: "icon-dark-rollover.png",
    size: 23,
    palette: {
      primary: [255, 255, 255, 255],
      secondary: [215, 218, 224, 220],
      muted: [175, 180, 188, 165],
      accent: [88, 194, 122, 255]
    }
  },
  {
    file: "icon-light.png",
    size: 23,
    palette: {
      primary: [42, 44, 50, 235],
      secondary: [72, 75, 84, 190],
      muted: [110, 114, 124, 135],
      accent: [42, 138, 76, 255]
    }
  },
  {
    file: "icon-light-rollover.png",
    size: 23,
    palette: {
      primary: [16, 18, 22, 255],
      secondary: [50, 54, 62, 220],
      muted: [92, 96, 106, 165],
      accent: [34, 128, 68, 255]
    }
  },
  {
    file: "logo-128.png",
    size: 128,
    palette: {
      bg: [22, 22, 26, 255],
      rim: [255, 255, 255, 28],
      primary: [244, 244, 245, 255],
      secondary: [180, 182, 190, 200],
      muted: [114, 116, 126, 145],
      accent: [76, 178, 109, 255]
    }
  }
];

for (const spec of SPECS) {
  const buf = renderMark(spec.size, spec.palette);
  fs.writeFileSync(path.join(OUT_DIR, spec.file), buf);
}

console.log(`Generated ${SPECS.length} icons in assets/icons/.`);
