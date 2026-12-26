import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import cp from "node:child_process";
import crypto from "node:crypto";
import type { NodeBridge } from "../../src/client/core/platform";
import { buildStoragePaths } from "../../src/client/state/config";
import {
  buildFolderTrees,
  classifyExtension,
  getSpriteFrameCount,
  getSpriteTranslatePercent,
  isVerticalSpriteSheet,
  loadIndexCache,
  PREVIEW_FOLDER_NAME,
  saveIndexCache,
  scanFoldersAsync,
  scanFoldersSync
} from "../../src/client/core/scanner";

const nb: NodeBridge = { fs, path, os, cp, crypto, platform: process.platform };

test("detects Mister Horse 10-frame vertical sprite sheets and computes exact slice offsets", () => {
  assert.equal(isVerticalSpriteSheet(320, 1800), true);
  assert.equal(isVerticalSpriteSheet(1920, 1080), false);
  assert.equal(isVerticalSpriteSheet(1080, 1920), false);
  assert.equal(isVerticalSpriteSheet(0, 1800), false);

  assert.equal(getSpriteFrameCount(320, 1800), 10);
  assert.equal(isVerticalSpriteSheet(320, 1440), true); // 8-frame ffmpeg sprite sheet
  assert.equal(getSpriteFrameCount(320, 1440), 8);
  assert.equal(getSpriteTranslatePercent(0.0, 10), 0);
  assert.equal(getSpriteTranslatePercent(0.55, 10), -50);
  assert.equal(getSpriteTranslatePercent(1.0, 10), -90);
});

test("classifies universal Premiere Pro video, audio, and image formats including .wmv/.avi/.mxf/.wma/.psd/.heic", () => {
  for (const v of [".mp4", ".mov", ".wmv", ".avi", ".mkv", ".webm", ".mxf", ".flv", ".mts", ".m2ts", ".mpg", ".mpeg", ".vob", ".3gp", ".ogv", ".r3d", ".braw"]) {
    assert.equal(classifyExtension(v), "video", `expected video for ${v}`);
  }
  for (const a of [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".aif", ".aiff", ".opus", ".wma", ".ac3", ".amr", ".caf", ".wv", ".ape"]) {
    assert.equal(classifyExtension(a), "audio", `expected audio for ${a}`);
  }
  for (const img of [".png", ".jpg", ".webp", ".gif", ".svg", ".avif", ".heic", ".psd", ".tga", ".tif", ".tiff", ".exr", ".ai", ".eps"]) {
    assert.equal(classifyExtension(img), "image", `expected image for ${img}`);
  }
  for (const ignored of [".csv", ".json", ".url", ".txt", ".exe", ".ds_store"]) {
    assert.equal(classifyExtension(ignored), "", `expected ignored for ${ignored}`);
  }
});

test("scans nested folders, links _Mister Horse Previews, ignores dot/AppleDouble files, and diffs cleanly", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "asset-deck-scan-"));
  try {
    const libDir = path.join(tmpRoot, "PackA");
    const sfxDir = path.join(libDir, "SFX", "Hits");
    const vidDir = path.join(libDir, "Overlays");
    const prevSfxDir = path.join(libDir, PREVIEW_FOLDER_NAME, "SFX", "Hits");
    const prevVidDir = path.join(libDir, PREVIEW_FOLDER_NAME, "Overlays");
    const ignoredGit = path.join(libDir, ".git");

    fs.mkdirSync(sfxDir, { recursive: true });
    fs.mkdirSync(vidDir, { recursive: true });
    fs.mkdirSync(prevSfxDir, { recursive: true });
    fs.mkdirSync(prevVidDir, { recursive: true });
    fs.mkdirSync(ignoredGit, { recursive: true });

    fs.writeFileSync(path.join(sfxDir, "Impact 01.wav"), Buffer.alloc(64));
    fs.writeFileSync(path.join(sfxDir, "._Impact 01.wav"), Buffer.alloc(32)); // macOS AppleDouble must be skipped
    fs.writeFileSync(path.join(prevSfxDir, "Impact 01.wav.png"), Buffer.alloc(16));

    fs.writeFileSync(path.join(vidDir, "Film Burn.mp4"), Buffer.alloc(128));
    fs.writeFileSync(path.join(prevVidDir, "Film Burn.mp4.jpg"), Buffer.alloc(32));
    fs.writeFileSync(path.join(prevVidDir, "Film Burn.mp4.webp"), Buffer.alloc(32));

    fs.writeFileSync(path.join(libDir, "Logo.png"), Buffer.alloc(48));
    fs.writeFileSync(path.join(ignoredGit, "noise.wav"), Buffer.alloc(16));

    const missingDir = path.join(tmpRoot, "DisconnectedDrive");
    const res1 = scanFoldersSync([libDir, missingDir], nb);

    assert.equal(res1.items.length, 3);
    assert.equal(res1.folderMeta.length, 2);
    assert.equal(res1.folderMeta[0]?.count, 3);
    assert.equal(res1.folderMeta[1]?.missing, true);

    const wavItem = res1.items.find((i) => i.ext === ".wav");
    const mp4Item = res1.items.find((i) => i.ext === ".mp4");
    assert.ok(wavItem && wavItem.poster.endsWith("Impact 01.wav.png"));
    assert.ok(mp4Item && mp4Item.poster.endsWith("Film Burn.mp4.jpg"));
    assert.ok(mp4Item && mp4Item.anim.endsWith("Film Burn.mp4.webp"));

    const treeMap = buildFolderTrees(res1.folderMeta, res1.items);
    assert.equal(treeMap.get("dir:0:SFX/Hits")?.directCount, 1);
    assert.equal(treeMap.get("dir:0:")?.totalCount, 3);

    // Save & reload index cache
    const dataDir = path.join(tmpRoot, "data");
    const paths = buildStoragePaths(nb, path.join(dataDir, "config.json"), dataDir);
    saveIndexCache(paths, [libDir, missingDir], res1.folderMeta, res1.items, nb);
    const cached = loadIndexCache(paths, [libDir, missingDir], nb);
    assert.ok(cached !== null);
    assert.equal(cached.items.length, 3);
    assert.equal(cached.signature, res1.signature);

    // Adding a file changes index signature
    fs.writeFileSync(path.join(sfxDir, "Whoosh 02.mp3"), Buffer.alloc(96));
    const res2 = scanFoldersSync([libDir, missingDir], nb);
    assert.equal(res2.items.length, 4);
    assert.notEqual(res2.signature, res1.signature);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("scanFoldersAsync matches sync scan, routes exotic images for thumbnailing, and honors abort signal", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "asset-deck-async-"));
  try {
    const pack = path.join(tmpRoot, "MixedPack");
    fs.mkdirSync(path.join(pack, "Legacy"), { recursive: true });
    fs.writeFileSync(path.join(pack, "Legacy", "RetroClip.wmv"), Buffer.alloc(128));
    fs.writeFileSync(path.join(pack, "Legacy", "OldReel.avi"), Buffer.alloc(256));
    fs.writeFileSync(path.join(pack, "Legacy", "Voice.wma"), Buffer.alloc(64));
    fs.writeFileSync(path.join(pack, "LayerComp.psd"), Buffer.alloc(512));
    fs.writeFileSync(path.join(pack, "Native.png"), Buffer.alloc(64));
    fs.writeFileSync(path.join(pack, "metadata.csv"), Buffer.alloc(32));

    const syncRes = scanFoldersSync([pack], nb);
    const asyncRes = await scanFoldersAsync([pack], undefined, nb);
    assert.ok(asyncRes !== null);
    assert.equal(asyncRes.items.length, 5);
    assert.equal(asyncRes.items.length, syncRes.items.length);

    // Exotic non-browser image (.psd) leaves poster empty so MediaCacheManager thumbnails it; native .png sets poster
    const psd = asyncRes.items.find((i) => i.ext === ".psd");
    const png = asyncRes.items.find((i) => i.ext === ".png");
    const wmv = asyncRes.items.find((i) => i.ext === ".wmv");
    assert.ok(psd && psd.poster === "");
    assert.ok(png && png.poster === png.path);
    assert.ok(wmv && wmv.kind === "video");

    // Pre-aborted signal returns null cleanly
    const aborted = await scanFoldersAsync([pack], { signal: { aborted: true } }, nb);
    assert.equal(aborted, null);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
