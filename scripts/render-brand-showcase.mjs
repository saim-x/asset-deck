#!/usr/bin/env node
/**
 * Brand Wordmark & Serene Nature UI Showcase Compositor for Asset Deck.
 *
 * Renders:
 *   1. Transparent SF Pro Display monochrome wordmarks (`assets/branding/wordmark-light.png` & `wordmark-dark.png`)
 *   2. Serene Nature daylight hero banner (`docs/branding/hero-banner.png`)
 *   3. Serene Nature framed showcase screenshots (`docs/screenshots/*.png`)
 *
 * Follows serene-nature-ui strictly: calm optical sky quiet zone, single floating product pane
 * (zero nested containers, zero fake traffic-light dots, zero fluff badges), SF Pro Display only.
 *
 * Usage:
 *   node scripts/render-brand-showcase.mjs \
 *     --raw-dir <dir-with-raw-ui-pngs> \
 *     --day-backdrop <path-to-daylight-scene.jpg> \
 *     --dusk-backdrop <path-to-dusk-scene.jpg>
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const ROOT = process.cwd();
const BRAND_DIR = path.join(ROOT, "assets", "branding");
const DOCS_BRAND_DIR = path.join(ROOT, "docs", "branding");
const SHOTS_DIR = path.join(ROOT, "docs", "screenshots");

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : "";
}

const RAW_DIR = path.resolve(getArg("--raw-dir") || SHOTS_DIR);
const DAY_BACKDROP = path.resolve(getArg("--day-backdrop") || "");
const DUSK_BACKDROP = path.resolve(getArg("--dusk-backdrop") || DAY_BACKDROP);

if (!DAY_BACKDROP || !fs.existsSync(DAY_BACKDROP)) {
  console.error("Missing --day-backdrop image path.");
  process.exit(1);
}

function findLocalChromiumExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
          ]
        : [];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function toDataUri(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  return `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
}

const SYMBOL_SVG = `<svg viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">
  <polygon points="38,0 62,0 100,38 69,38 50,19 31,38 0,38"></polygon>
  <polygon points="19,50 100,50 81,69 0,69"></polygon>
  <polygon points="19,81 100,81 81,100 0,100"></polygon>
</svg>`;

const FONT_STACK = `"SF Pro Display", -apple-system, BlinkMacSystemFont, "Instrument Sans", sans-serif`;

const dayUri = toDataUri(DAY_BACKDROP);
const duskUri = fs.existsSync(DUSK_BACKDROP) ? toDataUri(DUSK_BACKDROP) : dayUri;

fs.mkdirSync(BRAND_DIR, { recursive: true });
fs.mkdirSync(DOCS_BRAND_DIR, { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });

const executablePath = findLocalChromiumExecutable();
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {})
});

try {
  // 1. Monochrome SF Pro Display Wordmarks (Light Mode + Dark Mode, transparent PNG @2x)
  for (const variant of [
    { name: "wordmark-light.png", color: "#0E121B" },
    { name: "wordmark-dark.png", color: "#F5F5F7" }
  ]) {
    const ctx = await browser.newContext({
      viewport: { width: 320, height: 64 },
      deviceScaleFactor: 2
    });
    const page = await ctx.newPage();
    await page.setContent(`<!DOCTYPE html><html><head><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        width: 320px; height: 64px;
        background: transparent;
        display: flex; align-items: center; justify-content: center;
        font-family: ${FONT_STACK};
        -webkit-font-smoothing: antialiased;
      }
      .lockup {
        display: inline-flex;
        align-items: center;
        gap: 13px;
        color: ${variant.color};
      }
      .lockup svg {
        width: 28px;
        height: 28px;
        display: block;
      }
      .lockup span {
        font-size: 30px;
        font-weight: 600;
        letter-spacing: -0.032em;
        line-height: 1;
      }
    </style></head><body>
      <div class="lockup">${SYMBOL_SVG}<span>Asset Deck</span></div>
    </body></html>`);
    await page.waitForTimeout(60);
    await page.screenshot({
      path: path.join(BRAND_DIR, variant.name),
      omitBackground: true
    });
    await ctx.close();
  }

  // 2. Serene Nature Hero Banner (1440x920 @1.5x -> crisp 2160x1380)
  // Calm open daylight sky quiet zone on top with bare SF Pro Display wordmark + short quiet subtitle,
  // single elevated Asset Deck real-library window floating over sunlit alpine meadow.
  const heroUiPath = path.join(RAW_DIR, "hero-compact.png");
  if (fs.existsSync(heroUiPath)) {
    const heroUiUri = toDataUri(heroUiPath);
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 920 },
      deviceScaleFactor: 1.5
    });
    const page = await ctx.newPage();
    await page.setContent(`<!DOCTYPE html><html><head><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        width: 1440px; height: 920px;
        overflow: hidden;
        background: transparent;
        font-family: ${FONT_STACK};
        -webkit-font-smoothing: antialiased;
      }
      .stage {
        position: relative;
        width: 1440px;
        height: 920px;
        border-radius: 26px;
        overflow: hidden;
        background: url("${dayUri}") center 58% / cover no-repeat;
        display: flex;
        flex-direction: column;
        align-items: center;
        padding: 44px 72px 46px;
      }
      /* Whisper-soft optical sky veil so deep obsidian SF Pro Display reads effortlessly */
      .stage::before {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(
          to bottom,
          rgba(255, 255, 255, 0.24) 0%,
          rgba(255, 255, 255, 0.08) 34%,
          rgba(15, 23, 42, 0.0) 64%,
          rgba(15, 23, 42, 0.14) 100%
        );
        pointer-events: none;
      }
      .hero-head {
        position: relative;
        z-index: 2;
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        margin-bottom: 30px;
      }
      .hero-brand {
        display: inline-flex;
        align-items: center;
        gap: 12px;
        color: #0E121B;
      }
      .hero-brand svg {
        width: 26px;
        height: 26px;
        display: block;
      }
      .hero-brand h1 {
        font-size: 32px;
        font-weight: 600;
        letter-spacing: -0.034em;
        line-height: 1.05;
      }
      .hero-sub {
        margin-top: 9px;
        font-size: 16px;
        font-weight: 400;
        letter-spacing: -0.014em;
        color: rgba(14, 18, 27, 0.68);
      }
      .app-frame {
        position: relative;
        z-index: 2;
        width: 1120px;
        flex: 1;
        min-height: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .app-frame img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        border-radius: 14px;
        box-shadow:
          0 34px 80px rgba(15, 23, 42, 0.34),
          0 10px 26px rgba(15, 23, 42, 0.18),
          0 0 0 1px rgba(255, 255, 255, 0.18);
      }
    </style></head><body>
      <div class="stage">
        <div class="hero-head">
          <div class="hero-brand">${SYMBOL_SVG}<h1>Asset Deck</h1></div>
          <p class="hero-sub">Local asset browser and audition deck for Adobe Premiere Pro</p>
        </div>
        <div class="app-frame">
          <img src="${heroUiUri}" alt="" />
        </div>
      </div>
    </body></html>`);
    await page.waitForTimeout(80);
    await page.screenshot({
      path: path.join(DOCS_BRAND_DIR, "hero-banner.png"),
      omitBackground: true
    });
    await ctx.close();
  }

  // 3. Serene Nature Framed Showcase Screenshots (single clean pane over calm landscape, zero clutter)
  const framedShots = [
    { file: "hero-compact.png", backdrop: dayUri, w: 1200, h: 784, pad: 44, pos: "center 60%" },
    { file: "grid-view.png", backdrop: duskUri, w: 1200, h: 784, pad: 44, pos: "center 58%" },
    { file: "command-palette.png", backdrop: dayUri, w: 1200, h: 784, pad: 44, pos: "center 52%" },
    { file: "settings-storage.png", backdrop: duskUri, w: 1200, h: 784, pad: 44, pos: "center 65%" },
    { file: "narrow-dock.png", backdrop: dayUri, w: 640, h: 784, pad: 48, pos: "center 62%" },
    { file: "onboarding.png", backdrop: duskUri, w: 1020, h: 640, pad: 44, pos: "center 55%" }
  ];

  for (const spec of framedShots) {
    const rawPath = path.join(RAW_DIR, spec.file);
    if (!fs.existsSync(rawPath)) continue;
    const rawUri = toDataUri(rawPath);
    const ctx = await browser.newContext({
      viewport: { width: spec.w, height: spec.h },
      deviceScaleFactor: 1.5
    });
    const page = await ctx.newPage();
    await page.setContent(`<!DOCTYPE html><html><head><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body {
        width: ${spec.w}px; height: ${spec.h}px;
        overflow: hidden;
        background: transparent;
      }
      .canvas {
        width: ${spec.w}px;
        height: ${spec.h}px;
        border-radius: 22px;
        overflow: hidden;
        background: url("${spec.backdrop}") ${spec.pos} / cover no-repeat;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: ${spec.pad}px;
      }
      .canvas img {
        max-width: 100%;
        max-height: 100%;
        width: auto;
        height: auto;
        display: block;
        border-radius: 13px;
        box-shadow:
          0 28px 66px rgba(15, 23, 42, 0.34),
          0 8px 22px rgba(15, 23, 42, 0.18),
          0 0 0 1px rgba(255, 255, 255, 0.18);
      }
    </style></head><body>
      <div class="canvas"><img src="${rawUri}" alt="" /></div>
    </body></html>`);
    await page.waitForTimeout(60);
    await page.screenshot({
      path: path.join(SHOTS_DIR, spec.file),
      omitBackground: true
    });
    await ctx.close();
  }

  console.log("Rendered brand wordmarks, serene hero banner, and 6 serene-framed showcase screenshots.");
} finally {
  await browser.close();
}
