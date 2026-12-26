#!/usr/bin/env node
/**
 * Builds the zero-runtime-dependency Adobe Premiere Pro CEP extension bundle into dist/.
 * Enforces the < 250 KB total extension footprint budget and offline-only assets.
 */
import fs from "node:fs";
import path from "node:path";
import * as esbuild from "esbuild";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const BUDGET_BYTES = 250 * 1024;

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(path.join(DIST, "CSXS"), { recursive: true });
fs.mkdirSync(path.join(DIST, "jsx"), { recursive: true });
fs.mkdirSync(path.join(DIST, "client", "fonts"), { recursive: true });
fs.mkdirSync(path.join(DIST, "icons"), { recursive: true });

// 1. Bundle client TypeScript -> dist/client/app.js
await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "client", "main.ts")],
  outfile: path.join(DIST, "client", "app.js"),
  bundle: true,
  minify: true,
  format: "iife",
  platform: "browser",
  target: ["chrome99"],
  legalComments: "none"
});

// 2. Minify CSS -> dist/client/styles.css (keep relative ./fonts/ URL intact)
await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "client", "styles.css")],
  outfile: path.join(DIST, "client", "styles.css"),
  bundle: false,
  minify: true,
  target: ["chrome99"]
});

// 3. Copy static extension files
fs.copyFileSync(path.join(ROOT, "src", "client", "index.html"), path.join(DIST, "client", "index.html"));
fs.copyFileSync(path.join(ROOT, "CSXS", "manifest.xml"), path.join(DIST, "CSXS", "manifest.xml"));
fs.copyFileSync(path.join(ROOT, "jsx", "host.jsx"), path.join(DIST, "jsx", "host.jsx"));

// 4. Copy generated CEP panel tab icons
const iconsSrc = path.join(ROOT, "assets", "icons");
for (const name of ["icon-dark.png", "icon-dark-rollover.png", "icon-light.png", "icon-light-rollover.png"]) {
  const srcFile = path.join(iconsSrc, name);
  if (!fs.existsSync(srcFile)) {
    throw new Error(`Missing icon ${srcFile}. Run 'npm run icons' first.`);
  }
  fs.copyFileSync(srcFile, path.join(DIST, "icons", name));
}

// 5. Copy offline Latin subset Instrument Sans WOFF2 (~29 KB, zero network requests ever)
const fontSrc = path.join(
  ROOT,
  "node_modules",
  "@fontsource-variable",
  "instrument-sans",
  "files",
  "instrument-sans-latin-wght-normal.woff2"
);
if (!fs.existsSync(fontSrc)) {
  throw new Error(`Missing bundled Instrument Sans font: ${fontSrc}`);
}
fs.copyFileSync(
  fontSrc,
  path.join(DIST, "client", "fonts", "instrument-sans-latin-wght-normal.woff2")
);

// 6. Measure total extension bundle size and assert budget
function listFiles(dir) {
  let out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out = out.concat(listFiles(full));
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

const files = listFiles(DIST);
let totalBytes = 0;
console.log("Built Asset Deck CEP bundle (dist/):");
for (const f of files.sort()) {
  const size = fs.statSync(f).size;
  totalBytes += size;
  console.log(`  ${path.relative(DIST, f).padEnd(50)} ${(size / 1024).toFixed(1).padStart(6)} KB`);
}
console.log(`  ${"TOTAL".padEnd(50)} ${(totalBytes / 1024).toFixed(1).padStart(6)} KB (${totalBytes} bytes)`);

if (totalBytes > BUDGET_BYTES) {
  console.error(`Bundle size ${(totalBytes / 1024).toFixed(1)} KB exceeds ${(BUDGET_BYTES / 1024).toFixed(0)} KB budget!`);
  process.exit(1);
}
