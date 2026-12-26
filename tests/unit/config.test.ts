import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import cp from "node:child_process";
import crypto from "node:crypto";
import type { NodeBridge } from "../../src/client/core/platform";
import {
  buildStoragePaths,
  changeStorageDataDir,
  createDefaultState,
  loadPersistedState,
  migrateStateData,
  resolveStoragePaths,
  savePersistedState
} from "../../src/client/state/config";

const nb: NodeBridge = { fs, path, os, cp, crypto, platform: process.platform };

test("default state starts clean with zero folders for public first-run onboarding", () => {
  const s = createDefaultState();
  assert.deepEqual(s.folders, []);
  assert.equal(s.settings.hoverMode, "scrub");
  assert.equal(s.settings.insertMode, "overwrite");
  assert.equal(s.settings.useFreeTrack, true);
  assert.equal(s.settings.bakeAudioEffects, true);
});

test("migrates legacy v0 state cleanly into v2 without dropping user folders or preferences", () => {
  const legacy = {
    folders: ["/media/SFX", "/media/Overlays"],
    favorites: { "/Media/SFX/Hit.wav": true },
    recent: ["/Media/SFX/Hit.wav"],
    expandedFolders: { "0:": true },
    view: "hybrid",
    cardSize: 156,
    autoPlay: false,
    volume: 35,
    pitch: -3,
    reverse: true,
    withAudio: false,
    freeTrack: false,
    sort: "mtime-desc"
  };

  const migrated = migrateStateData(legacy);
  assert.deepEqual(migrated.folders, ["/media/SFX", "/media/Overlays"]);
  assert.equal(migrated.favorites["/media/sfx/hit.wav"], true);
  assert.deepEqual(migrated.recent, ["/media/sfx/hit.wav"]);
  assert.equal(migrated.settings.hoverMode, "off"); // mapped from autoPlay: false
  assert.equal(migrated.settings.useFreeTrack, false); // mapped from freeTrack: false
  assert.equal(migrated.volume, 35);
  assert.equal(migrated.pitch, -3);
  assert.equal(migrated.reverse, true);
  assert.equal(migrated.withAudio, false);
  assert.equal(migrated.sort, "mtime-desc");
});

test("persists state and switches storage directory via config pointer cleanly", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asset-deck-cfg-"));
  try {
    const pointerPath = path.join(tmp, "app-local", "config.json");
    const dirA = path.join(tmp, "storage-a");
    const dirB = path.join(tmp, "storage-b");

    const pathsA = buildStoragePaths(nb, pointerPath, dirA);
    const state = createDefaultState();
    state.folders = ["/samples/pack"];
    state.volume = 80;

    assert.equal(savePersistedState(pathsA, state, nb), true);
    fs.writeFileSync(pathsA.cachePath, '{"folders":[],"folderMeta":[],"items":[]}', "utf8");

    const pathsB = changeStorageDataDir(pathsA, dirB, state, nb);
    assert.ok(pathsB !== null);
    assert.equal(pathsB.dataDir, dirB);
    assert.equal(fs.existsSync(pointerPath), true);
    assert.equal(fs.existsSync(pathsB.statePath), true);
    assert.equal(fs.existsSync(pathsB.cachePath), true);

    const reloaded = loadPersistedState(pathsB, nb);
    assert.deepEqual(reloaded.folders, ["/samples/pack"]);
    assert.equal(reloaded.volume, 80);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("handles UTF-8 BOM in config.json pointer and state.json without falling back", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asset-deck-bom-"));
  const prevLocalAppData = process.env.LOCALAPPDATA;
  const prevXdg = process.env.XDG_DATA_HOME;
  try {
    const fakeHome = path.join(tmp, "home");
    const customData = path.join(tmp, "custom-drive", "AssetDeckData");
    const fakeNb: NodeBridge = {
      fs,
      path,
      os: { ...os, homedir: () => fakeHome },
      cp,
      crypto,
      platform: process.platform
    };

    if (process.platform === "win32") {
      process.env.LOCALAPPDATA = path.join(fakeHome, "AppData", "Local");
    } else if (process.platform !== "darwin") {
      process.env.XDG_DATA_HOME = path.join(fakeHome, ".local", "share");
    }

    const initialPaths = resolveStoragePaths(fakeNb);
    assert.ok(initialPaths);

    // Simulate PowerShell 5.1 Set-Content -Encoding UTF8 (writes EF BB BF BOM)
    fs.mkdirSync(path.dirname(initialPaths.pointerPath), { recursive: true });
    fs.writeFileSync(
      initialPaths.pointerPath,
      "\uFEFF" + JSON.stringify({ dataDir: customData }),
      "utf8"
    );

    const resolved = resolveStoragePaths(fakeNb);
    assert.ok(resolved);
    assert.equal(resolved.dataDir, customData);

    fs.mkdirSync(customData, { recursive: true });
    fs.writeFileSync(
      resolved.statePath,
      "\uFEFF" + JSON.stringify({ folders: ["/media/sound-pack"], volume: 65 }),
      "utf8"
    );

    const loaded = loadPersistedState(resolved, fakeNb);
    assert.deepEqual(loaded.folders, ["/media/sound-pack"]);
    assert.equal(loaded.volume, 65);
  } finally {
    if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prevLocalAppData;
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
