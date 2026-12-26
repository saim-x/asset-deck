#!/usr/bin/env node
/**
 * Real-Library Showcase Screenshot Generator for Asset Deck.
 *
 * Loads a real user `state.json` (passed via `--state <path>`) and captures high-DPI (2x)
 * documentation screenshots into `docs/screenshots/` using the built `dist/client/` bundle
 * and real local thumbnails, video frames, sprite sheets, and extracted audio waveforms.
 *
 * Usage:
 *   node scripts/capture-showcase.mjs --state /path/to/state.json [--display-data-dir /path/to/cache]
 */
import cp from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const ROOT = process.cwd();
const CLIENT_DIR = path.join(ROOT, "dist", "client");

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : "";
}

const SCREENSHOTS_DIR = getArg("--out-dir")
  ? path.resolve(getArg("--out-dir"))
  : path.join(ROOT, "docs", "screenshots");

const STATE_PATH = getArg("--state");
const DISPLAY_DATA_DIR = getArg("--display-data-dir");
const RENAME_ARG = getArg("--rename");

// Optional CLI label remapping (--rename "OldName=NewName,Old2=New2") for clean showcase captures
// without ever modifying the user's real folders on disk.
const RENAME_MAP = new Map();
if (RENAME_ARG) {
  for (const pair of RENAME_ARG.split(",")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const from = pair.slice(0, eq).trim().toLowerCase();
    const to = pair.slice(eq + 1).trim();
    if (from && to) RENAME_MAP.set(from, to);
  }
}

function mapDisplaySegment(seg) {
  return RENAME_MAP.get(seg.toLowerCase()) || seg;
}

if (!STATE_PATH || !fs.existsSync(STATE_PATH)) {
  console.error("Usage: node scripts/capture-showcase.mjs --state <path-to-state.json> [--display-data-dir <label>]");
  process.exit(1);
}
if (!fs.existsSync(path.join(CLIENT_DIR, "app.js"))) {
  console.error("Missing dist/client/app.js. Run 'npm run build' first.");
  process.exit(1);
}

const AUDIO_EXT = new Set([
  ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".flac", ".aif", ".aiff", ".opus",
  ".wma", ".amr", ".ac3", ".mka", ".caf", ".au", ".m4b", ".m4r", ".alac", ".wv", ".ape", ".mp2"
]);
const VIDEO_EXT = new Set([
  ".mp4", ".mov", ".wmv", ".avi", ".mkv", ".webm", ".mxf", ".m4v",
  ".flv", ".f4v", ".ts", ".mts", ".m2ts", ".mpg", ".mpeg", ".vob",
  ".3gp", ".3g2", ".ogv", ".asf", ".divx", ".rmvb", ".r3d", ".braw", ".dng", ".gifv"
]);
const IMAGE_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".svg",
  ".avif", ".jfif", ".ico", ".heic", ".heif", ".psd", ".ai", ".eps", ".tga", ".exr", ".dpx", ".hdr"
]);
const NATIVE_IMAGE_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".avif", ".jfif", ".ico"
]);
const PREVIEW_FOLDER_NAME = "_Mister Horse Previews";
const IGNORED_DIRS = new Set([PREVIEW_FOLDER_NAME, ".git", "node_modules", "__MACOSX", ".Trash"]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml"
};

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function classifyExt(ext) {
  if (AUDIO_EXT.has(ext)) return "audio";
  if (VIDEO_EXT.has(ext)) return "video";
  if (IMAGE_EXT.has(ext)) return "image";
  return "";
}

function indexPreviews(previewRoot) {
  const map = new Map();
  if (!fs.existsSync(previewRoot)) return map;
  function walk(dir, prefix) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      const rel = prefix ? prefix + "/" + ent.name : ent.name;
      if (ent.isDirectory()) walk(full, rel);
      else if (ent.isFile()) map.set(rel.toLowerCase(), full);
    }
  }
  walk(previewRoot, "");
  return map;
}

function scanRealFolders(folders) {
  const items = [];
  const folderMeta = [];

  for (let fi = 0; fi < folders.length; fi++) {
    const root = folders[fi];
    const rootName = path.basename(root) || root;
    const fm = { root, name: rootName, count: 0, missing: false, audio: 0, video: 0, image: 0 };
    if (!fs.existsSync(root)) {
      fm.missing = true;
      folderMeta.push(fm);
      continue;
    }
    const previewMap = indexPreviews(path.join(root, PREVIEW_FOLDER_NAME));

    function walk(dir) {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (ent.name.startsWith("._")) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (!IGNORED_DIRS.has(ent.name)) walk(full);
          continue;
        }
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        const kind = classifyExt(ext);
        if (!kind) continue;

        let size = 0;
        let mtime = 0;
        try {
          const st = fs.statSync(full);
          size = st.size;
          mtime = st.mtimeMs;
        } catch {
          // ignore
        }

        const rel = path.relative(root, full);
        const relPosix = rel.split(path.sep).join("/");
        const relParts = relPosix.split("/");
        const dirParts = relParts.slice(0, -1);
        const dirRel = dirParts.join("/");
        const relLower = relPosix.toLowerCase();

        let poster = "";
        let anim = "";
        if (kind === "audio") {
          poster = previewMap.get(relLower + ".png") || "";
        } else if (kind === "video") {
          anim = previewMap.get(relLower + ".webp") || "";
          poster = previewMap.get(relLower + ".jpg") || previewMap.get(relLower + ".png") || anim || "";
        } else if (kind === "image") {
          poster = NATIVE_IMAGE_EXT.has(ext) ? full : "";
        }

        const displayName = ent.name.slice(0, ent.name.length - ext.length);
        const folderLabel = dirParts.length > 0 ? dirParts.join(" / ") : rootName;

        items.push({
          key: full.toLowerCase(),
          path: full,
          name: displayName,
          fileName: ent.name,
          ext,
          kind,
          rootIdx: fi,
          rootName,
          dirRel,
          topSub: dirParts[0] || "",
          folderLabel,
          binParts: [rootName].concat(dirParts),
          size,
          mtime,
          poster,
          anim,
          searchHay: (displayName + " " + folderLabel + " " + ext).toLowerCase()
        });
        fm.count++;
        fm[kind]++;
      }
    }

    walk(root);
    folderMeta.push(fm);
  }

  return { items, folderMeta };
}

function hasBinary(name) {
  try {
    cp.execFileSync(name, ["-version"], { stdio: "ignore", timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

function probeMedia(filePath) {
  try {
    const out = cp.execFileSync(
      "ffprobe",
      [
        "-v", "error",
        "-show_entries", "format=duration:stream=width,height",
        "-of", "json",
        filePath
      ],
      { encoding: "utf8", timeout: 4000 }
    );
    const parsed = JSON.parse(out);
    const dur = parsed.format?.duration ? parseFloat(parsed.format.duration) : undefined;
    const vidStream = (parsed.streams || []).find((s) => s.width > 0 && s.height > 0);
    return {
      duration: Number.isFinite(dur) && dur > 0 ? dur : undefined,
      width: vidStream?.width,
      height: vidStream?.height
    };
  } catch {
    return {};
  }
}

function extractPeaksFromSamples(samples, bins = 96) {
  const len = samples.length;
  if (len === 0) return new Array(bins).fill(0);
  const raw = new Float32Array(bins);
  const blockSize = len / bins;
  let globalMax = 0;
  for (let b = 0; b < bins; b++) {
    const start = Math.floor(b * blockSize);
    const end = Math.min(len, Math.max(start + 1, Math.floor((b + 1) * blockSize)));
    let peak = 0;
    let sumSq = 0;
    let count = 0;
    for (let i = start; i < end; i++) {
      const v = Math.abs(samples[i]);
      if (v > peak) peak = v;
      sumSq += v * v;
      count++;
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    const w = peak * 0.68 + rms * 0.32;
    raw[b] = w;
    if (w > globalMax) globalMax = w;
  }
  const norm = globalMax > 0.0001 ? 1 / globalMax : 0;
  return Array.from(raw, (v) =>
    Math.max(0, Math.min(255, Math.round((norm > 0 ? Math.pow(v * norm, 0.82) : 0) * 255)))
  );
}

function extractRealAudioPeaks(filePath) {
  try {
    const buf = cp.execFileSync(
      "ffmpeg",
      ["-v", "error", "-threads", "1", "-t", "180", "-i", filePath, "-ac", "1", "-ar", "400", "-f", "s16le", "pipe:1"],
      { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }
    );
    if (!buf || buf.length < 32) return null;
    const count = Math.floor(buf.length / 2);
    const samples = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      samples[i] = buf.readInt16LE(i * 2) / 32768;
    }
    return extractPeaksFromSamples(samples, 96);
  } catch {
    return null;
  }
}

function extractRealVideoThumb(filePath, outFile, duration) {
  try {
    const seek = duration && duration > 0.5 ? Math.min(duration * 0.25, 2.0) : 0.2;
    cp.execFileSync(
      "ffmpeg",
      [
        "-v", "error", "-threads", "1",
        "-noaccurate_seek", "-ss", seek.toFixed(2),
        "-i", filePath,
        "-frames:v", "1",
        "-vf", "scale=320:180:force_original_aspect_ratio=increase,crop=320:180",
        "-q:v", "4",
        "-y", outFile
      ],
      { timeout: 6000 }
    );
    return fs.existsSync(outFile) && fs.statSync(outFile).size > 0;
  } catch {
    return false;
  }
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

const rawState = JSON.parse(stripBom(fs.readFileSync(STATE_PATH, "utf8")));
const realFolders = Array.isArray(rawState.folders) ? rawState.folders : [];
if (realFolders.length === 0) {
  console.error("No folders found in state.json:", STATE_PATH);
  process.exit(1);
}

const { items, folderMeta } = scanRealFolders(realFolders);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const useFfmpeg = hasBinary("ffmpeg") && hasBinary("ffprobe");
const tmpThumbsDir = fs.mkdtempSync(path.join(os.tmpdir(), "asset-deck-showcase-"));

// Pre-warm real metadata, waveforms, and video thumbnails for the top items shown in each showcase view
function findTopItems(predicate, limit) {
  return items
    .filter(predicate)
    .sort((a, b) => collator.compare(a.name, b.name))
    .slice(0, limit);
}

// Pick clean showcase scopes from the real library
const subCounts = new Map();
for (const it of items) {
  if (!it.dirRel) continue;
  const scope = `dir:${it.rootIdx}:${it.dirRel}`;
  const entry = subCounts.get(scope) || { scope, rootIdx: it.rootIdx, dirRel: it.dirRel, audio: 0, video: 0, total: 0 };
  entry.total++;
  if (it.kind === "audio") entry.audio++;
  if (it.kind === "video") entry.video++;
  subCounts.set(scope, entry);
}

const allSubs = Array.from(subCounts.values());
// Hero scope: prefer a large rich audio/music/SFX folder with clean titles; Grid scope: rich video folder
const musicSub = allSubs.find((s) => /music/i.test(s.dirRel) && s.audio >= 20)
  || allSubs.filter((s) => s.audio >= 20).sort((a, b) => b.audio - a.audio)[0];
const sfxSub = allSubs.find((s) => /sound effects/i.test(s.dirRel) && s.audio >= 20)
  || allSubs.filter((s) => s.audio >= 20).sort((a, b) => b.audio - a.audio)[0];
const videoSub = allSubs.find((s) => /meme videos|videos/i.test(s.dirRel) && s.video >= 12)
  || allSubs.find((s) => /trending|overlays/i.test(s.dirRel) && s.video >= 12)
  || allSubs.filter((s) => s.video >= 12).sort((a, b) => b.video - a.video)[0];

const warmTargets = new Map();
const addWarm = (list) => {
  for (const it of list) warmTargets.set(it.key, it);
};

// Warm visible items across hero, grid, narrow, and root-all scopes
addWarm(findTopItems(() => true, 32));
if (musicSub) addWarm(findTopItems((it) => `dir:${it.rootIdx}:${it.dirRel}` === musicSub.scope, 24));
if (sfxSub) addWarm(findTopItems((it) => `dir:${it.rootIdx}:${it.dirRel}` === sfxSub.scope, 24));
if (videoSub) addWarm(findTopItems((it) => `dir:${it.rootIdx}:${it.dirRel}` === videoSub.scope, 28));

console.log(`Scanned ${items.length} real items across ${folderMeta.length} folders. Pre-warming ${warmTargets.size} visible showcase items...`);

if (useFfmpeg) {
  for (const it of warmTargets.values()) {
    const probed = probeMedia(it.path);
    if (probed.duration) it.duration = probed.duration;
    if (probed.width) it.width = probed.width;
    if (probed.height) it.height = probed.height;

    if (it.kind === "audio" && it.size <= 16 * 1024 * 1024) {
      const peaks = extractRealAudioPeaks(it.path);
      if (peaks) it.peaks = peaks;
    } else if (it.kind === "video" && !it.poster) {
      const hash = crypto.createHash("sha1").update(it.key).digest("hex").slice(0, 12);
      const outFile = path.join(tmpThumbsDir, `${hash}.jpg`);
      if (extractRealVideoThumb(it.path, outFile, it.duration)) {
        it.cachedThumb = outFile;
      }
    }
  }
}

// Map local image paths to loopback HTTP URLs so Chromium renders them cleanly without file:// restrictions
const mediaUrlById = new Map();
let mediaSeq = 0;
function registerMediaFile(diskPath) {
  if (!diskPath || !fs.existsSync(diskPath)) return "";
  const id = String(++mediaSeq);
  mediaUrlById.set(id, diskPath);
  return id;
}

// Prepare sanitized display payload for the browser (zero real filesystem paths leaked into DOM tooltips)
const sanitizedFolders = folderMeta.map((fm) => `/library/${mapDisplaySegment(fm.name)}`);
const sanitizedMeta = folderMeta.map((fm, idx) => ({
  ...fm,
  name: mapDisplaySegment(fm.name),
  root: sanitizedFolders[idx]
}));

function mapDirRel(dirRel) {
  if (!dirRel) return "";
  return dirRel.split("/").map(mapDisplaySegment).join("/");
}

function buildClientItems(baseUrl) {
  return items.map((it) => {
    const posterId = it.poster ? registerMediaFile(it.poster) : "";
    const cachedId = !posterId && it.cachedThumb ? registerMediaFile(it.cachedThumb) : "";
    const dispRoot = mapDisplaySegment(it.rootName);
    const dispDirRel = mapDirRel(it.dirRel);
    const dispDirParts = dispDirRel ? dispDirRel.split("/") : [];
    const dispFolderLabel = dispDirParts.length > 0 ? dispDirParts.join(" / ") : dispRoot;
    return {
      ...it,
      rootName: dispRoot,
      dirRel: dispDirRel,
      topSub: dispDirParts[0] || "",
      folderLabel: dispFolderLabel,
      binParts: [dispRoot].concat(dispDirParts),
      // Logical display path uses clean virtual root so no machine-specific drive/user prefix ever appears
      path: `${sanitizedFolders[it.rootIdx]}/${dispDirRel ? dispDirRel + "/" : ""}${it.fileName}`,
      poster: posterId ? `${baseUrl}media/${posterId}` : "",
      cachedThumb: cachedId ? `${baseUrl}media/${cachedId}` : "",
      anim: "",
      searchHay: (it.name + " " + dispFolderLabel + " " + it.ext).toLowerCase()
    };
  });
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      if (reqPath === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (reqPath.startsWith("/media/")) {
        const id = reqPath.slice("/media/".length);
        const diskPath = mediaUrlById.get(id);
        if (!diskPath || !fs.existsSync(diskPath)) {
          res.writeHead(404);
          res.end();
          return;
        }
        const ext = path.extname(diskPath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
        fs.createReadStream(diskPath).pipe(res);
        return;
      }

      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const full = path.join(CLIENT_DIR, rel);
      if (!full.startsWith(CLIENT_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

const { server, port } = await startServer();
const baseUrl = `http://127.0.0.1:${port}/`;
const clientItems = buildClientItems(baseUrl);
const executablePath = findLocalChromiumExecutable();

// Compute realistic cache stats from actual library size
const videoCount = items.filter((i) => i.kind === "video").length;
const audioCount = items.filter((i) => i.kind === "audio").length;
const displayDir = DISPLAY_DATA_DIR || path.dirname(STATE_PATH);

const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : {})
});

try {
  const context = await browser.newContext({
    viewport: { width: 1040, height: 680 },
    deviceScaleFactor: 2
  });

  await context.addInitScript(
    ({ folders, folderMetaPayload, itemsPayload, dataDirLabel, vCount, aCount }) => {
      window.__SHOWCASE_MODE__ = "real";
      window.__ASSET_DECK_MOCK__ = {
        folders,
        dataDir: dataDirLabel,
        cacheStats: {
          totalBytes: vCount * 24_000 + aCount * 420 + 4_200_000,
          thumbBytes: vCount * 24_000,
          waveformBytes: aCount * 420,
          renderBytes: 4_200_000,
          thumbCount: vCount,
          waveformCount: aCount,
          renderCount: 3
        },
        getFreeBytes: () => 67_645_734_912,
        scanFolders: (reqFolders) => {
          if (!reqFolders || reqFolders.length === 0 || window.__SHOWCASE_MODE__ === "empty") {
            return { items: [], folderMeta: [] };
          }
          return { items: itemsPayload, folderMeta: folderMetaPayload };
        },
        evalScript: (script) => {
          if (script.startsWith("AD_HOST.ping")) {
            return JSON.stringify({
              ok: true,
              hasProject: true,
              sequenceName: "Main Edit 4K",
              sequenceWidth: 3840,
              sequenceHeight: 2160,
              videoTracks: 4,
              audioTracks: 6,
              version: "26.0.0"
            });
          }
          return JSON.stringify({ ok: true });
        }
      };
    },
    {
      folders: sanitizedFolders,
      folderMetaPayload: sanitizedMeta,
      itemsPayload: clientItems,
      dataDirLabel: displayDir,
      vCount: videoCount,
      aCount: audioCount
    }
  );

  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("#hostStatusPill:not([hidden])");

  async function waitForImages() {
    await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll("img"));
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((r) => {
                img.addEventListener("load", r, { once: true });
                img.addEventListener("error", r, { once: true });
              })
        )
      );
      const ts = document.getElementById("toastStack");
      if (ts) ts.innerHTML = "";
    });
    await page.waitForTimeout(180);
  }

  async function takeCleanShot(fileName) {
    await page.evaluate(() => {
      const ts = document.getElementById("toastStack");
      if (ts) ts.innerHTML = "";
    });
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, fileName) });
  }

  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  // 1. Hero Compact View — real music / SFX scope with real extracted waveforms & live sidebar tree
  const heroScope = musicSub
    ? `dir:${musicSub.rootIdx}:${mapDirRel(musicSub.dirRel)}`
    : sfxSub
      ? `dir:${sfxSub.rootIdx}:${mapDirRel(sfxSub.dirRel)}`
      : "all";
  await page.evaluate((sc) => {
    window.__ASSET_DECK_PERF__.setView("hybrid");
    window.__ASSET_DECK_PERF__.setScope(sc);
  }, heroScope);
  await page.waitForSelector(".asset-card");
  await waitForImages();
  // Select the 2nd card cleanly so dock waveform + metadata + Insert CTA are live
  await page.click(".asset-card >> nth=1");
  await page.mouse.move(10, 10);
  await page.waitForTimeout(120);
  await takeCleanShot("hero-compact.png");

  // 2. Command Palette (Ctrl+K) over real library (keeping clean audio dock selection)
  await page.keyboard.press("Control+k");
  await page.waitForSelector("#paletteOverlay:not([hidden])");
  await page.keyboard.type("meme");
  await page.waitForTimeout(100);
  await takeCleanShot("command-palette.png");
  await page.keyboard.press("Escape");

  // 3. Settings -> Storage tab showing configured secondary drive & real cache telemetry
  await page.click("#settingsBtn");
  await page.waitForSelector("#settingsOverlay:not([hidden])");
  await page.waitForTimeout(220);
  await takeCleanShot("settings-storage.png");
  await page.keyboard.press("Escape");

  // 4. Grid View — real video folder with real diverse frames (.mp4/.wmv/.avi)
  const gridScope = videoSub ? `dir:${videoSub.rootIdx}:${mapDirRel(videoSub.dirRel)}` : "all";
  await page.evaluate((sc) => {
    window.__ASSET_DECK_PERF__.setView("grid");
    window.__ASSET_DECK_PERF__.setScope(sc);
  }, gridScope);
  await page.waitForSelector(".asset-window.view-grid .asset-card");
  await waitForImages();
  await page.click(".asset-card >> nth=3");
  await page.mouse.move(10, 10);
  await page.waitForTimeout(120);
  await takeCleanShot("grid-view.png");

  // 5. Narrow Dock (360x640) — real SFX folder in narrow docked Premiere Pro column
  const narrowScope = sfxSub ? `dir:${sfxSub.rootIdx}:${mapDirRel(sfxSub.dirRel)}` : heroScope;
  await page.evaluate((sc) => {
    window.__ASSET_DECK_PERF__.setView("hybrid");
    window.__ASSET_DECK_PERF__.setScope(sc);
  }, narrowScope);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.waitForSelector(".asset-card");
  await waitForImages();
  await page.click(".asset-card >> nth=0");
  await page.mouse.move(10, 10);
  await page.waitForTimeout(120);
  await takeCleanShot("narrow-dock.png");

  // 6. First-run empty onboarding state (clean public first launch)
  await page.setViewportSize({ width: 860, height: 520 });
  await page.evaluate(() => {
    window.__SHOWCASE_MODE__ = "empty";
    window.__ASSET_DECK_PERF__.reloadFromMock([]);
  });
  await page.waitForSelector("#onboardingState:not([hidden])");
  await page.waitForTimeout(100);
  await takeCleanShot("onboarding.png");

  console.log("Captured all 6 real-library showcase screenshots to docs/screenshots/");
} finally {
  await browser.close();
  server.close();
  fs.rmSync(tmpThumbsDir, { recursive: true, force: true });
}
