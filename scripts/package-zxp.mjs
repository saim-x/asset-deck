#!/usr/bin/env node
/**
 * Packages release artifacts into release/:
 *  1) asset-deck-v<ver>.zxp         (Adobe ZXP / Anastasiy Extension Manager / ZXPInstaller)
 *  2) asset-deck-v<ver>-windows.zip (One-click Windows installer + built extension)
 *  3) asset-deck-v<ver>-macos.zip   (One-click macOS installer + built extension)
 *  4) SHA256SUMS.txt
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import archiver from "archiver";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const RELEASE = path.join(ROOT, "release");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version || "1.0.0";

if (!fs.existsSync(path.join(DIST, "CSXS", "manifest.xml"))) {
  console.error("Missing dist/ build output. Run 'npm run build' first.");
  process.exit(1);
}

fs.rmSync(RELEASE, { recursive: true, force: true });
fs.mkdirSync(RELEASE, { recursive: true });

function createArchive(outFile, populate) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outFile);
    const archive = archiver("zip", { zlib: { level: 9 } });
    output.on("close", () => resolve(archive.pointer()));
    archive.on("error", reject);
    archive.pipe(output);
    populate(archive);
    archive.finalize();
  });
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

const zxpName = `asset-deck-v${VERSION}.zxp`;
const winName = `asset-deck-v${VERSION}-windows.zip`;
const macName = `asset-deck-v${VERSION}-macos.zip`;

const zxpPath = path.join(RELEASE, zxpName);
const winPath = path.join(RELEASE, winName);
const macPath = path.join(RELEASE, macName);

const INSTALL_WIN_NOTE = [
  `Asset Deck v${VERSION} — Windows Installation`,
  "===========================================",
  "",
  "1. Extract this entire ZIP folder.",
  "2. Double-click install.bat (or run: powershell -ExecutionPolicy Bypass -File install.ps1).",
  "3. Restart Adobe Premiere Pro.",
  "4. Open Window -> Extensions -> Asset Deck.",
  "",
  "To uninstall later, run uninstall.ps1.",
  ""
].join("\r\n");

const INSTALL_MAC_NOTE = [
  `Asset Deck v${VERSION} — macOS Installation`,
  "=========================================",
  "",
  "1. Extract this archive.",
  "2. Open Terminal in this folder and run: ./install.sh",
  "3. Restart Adobe Premiere Pro.",
  "4. Open Window -> Extensions -> Asset Deck.",
  "",
  "To uninstall later, run: ./uninstall.sh",
  ""
].join("\n");

// 1. ZXP package (mimetype uncompressed first per Adobe OCF/ZXP spec)
await createArchive(zxpPath, (arc) => {
  arc.append("application/vnd.adobe.air-ucf-package+zip", { name: "mimetype", store: true });
  arc.directory(DIST, false);
});

// 2. Windows one-click package
await createArchive(winPath, (arc) => {
  arc.file(path.join(ROOT, "installers", "windows", "install.bat"), { name: "install.bat" });
  arc.file(path.join(ROOT, "installers", "windows", "install.ps1"), { name: "install.ps1" });
  arc.file(path.join(ROOT, "installers", "windows", "uninstall.ps1"), { name: "uninstall.ps1" });
  arc.append(INSTALL_WIN_NOTE, { name: "INSTALL.txt" });
  arc.directory(DIST, "extension");
});

// 3. macOS one-click package (preserve executable bit 0o755 on .sh scripts)
await createArchive(macPath, (arc) => {
  arc.file(path.join(ROOT, "installers", "macos", "install.sh"), { name: "install.sh", mode: 0o755 });
  arc.file(path.join(ROOT, "installers", "macos", "uninstall.sh"), { name: "uninstall.sh", mode: 0o755 });
  arc.append(INSTALL_MAC_NOTE, { name: "INSTALL.txt" });
  arc.directory(DIST, "extension");
});

const sums = [zxpName, winName, macName]
  .map((name) => `${sha256File(path.join(RELEASE, name))}  ${name}`)
  .join("\n") + "\n";

fs.writeFileSync(path.join(RELEASE, "SHA256SUMS.txt"), sums, "utf8");

console.log("Packaged release artifacts in release/:");
for (const name of [zxpName, winName, macName, "SHA256SUMS.txt"]) {
  const bytes = fs.statSync(path.join(RELEASE, name)).size;
  console.log(`  ${name.padEnd(36)} ${(bytes / 1024).toFixed(1).padStart(6)} KB`);
}
