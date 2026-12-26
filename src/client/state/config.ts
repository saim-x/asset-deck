import type { AppSettings, AppState, Collection, SortMode, ViewMode } from "../types";
import { ensureDirSync, getDefaultAppDataDir, getNodeBridge, type NodeBridge } from "../core/platform";

export const STATE_SCHEMA_VERSION = 2;
export const MAX_RECENT_ITEMS = 80;

export interface StoragePaths {
  pointerPath: string;
  dataDir: string;
  statePath: string;
  cachePath: string;
  mediaCacheDir: string;
  thumbsDir: string;
  waveformsDir: string;
  proxiesDir: string;
  rendersDir: string;
}

export function createDefaultSettings(): AppSettings {
  return {
    hoverMode: "scrub",
    hoverDelayMs: 60,
    hoverVideoAudio: false,
    autoGeneratePreviews: true,
    insertMode: "overwrite",
    useFreeTrack: true,
    frameScale: "none",
    binMode: "mirror",
    bakeAudioEffects: true,
    maxCacheMB: 500
  };
}

export function createDefaultState(): AppState {
  return {
    version: STATE_SCHEMA_VERSION,
    folders: [],
    favorites: {},
    recent: [],
    collections: [],
    tags: {},
    expandedFolders: {},
    scope: "folders",
    includeNested: false,
    typeFilter: "all",
    extFilter: "all",
    durationFilter: "all",
    starredOnly: false,
    sort: "name-asc",
    search: "",
    view: "hybrid",
    cardSize: 164,
    volume: 100,
    pitch: 0,
    reverse: false,
    loopAudio: false,
    withAudio: true,
    batchLayout: "sequential",
    sidebarCollapsed: false,
    settings: createDefaultSettings()
  };
}

const VALID_VIEWS = new Set<ViewMode>(["grid", "hybrid", "list"]);
const VALID_SORTS = new Set<SortMode>([
  "name-asc",
  "name-desc",
  "size-desc",
  "mtime-desc",
  "duration-asc",
  "duration-desc"
]);

/**
 * Pure schema migration from legacy v0/v1 state.json payloads into v2 AppState.
 * Preserves user folders, favorites, recents, and preferences cleanly without data loss.
 */
export function migrateStateData(raw: unknown): AppState {
  const base = createDefaultState();
  if (!raw || typeof raw !== "object") return base;
  const src = raw as Record<string, unknown>;

  if (Array.isArray(src.folders)) {
    base.folders = src.folders.filter((f): f is string => typeof f === "string" && f.trim().length > 0);
  }
  if (src.favorites && typeof src.favorites === "object") {
    const favs: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(src.favorites as Record<string, unknown>)) {
      if (v) favs[k.toLowerCase()] = true;
    }
    base.favorites = favs;
  }
  if (Array.isArray(src.recent)) {
    base.recent = src.recent
      .filter((k): k is string => typeof k === "string" && k.length > 0)
      .map((k) => k.toLowerCase())
      .slice(0, MAX_RECENT_ITEMS);
  }
  if (Array.isArray(src.collections)) {
    const cols: Collection[] = [];
    for (const entry of src.collections) {
      if (entry && typeof entry === "object") {
        const c = entry as Record<string, unknown>;
        if (typeof c.id === "string" && typeof c.name === "string" && c.name.trim()) {
          const items = Array.isArray(c.items)
            ? c.items.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase())
            : [];
          cols.push({ id: c.id, name: c.name.trim(), items });
        }
      }
    }
    base.collections = cols;
  }
  if (src.tags && typeof src.tags === "object") {
    const nextTags: Record<string, string[]> = {};
    for (const [k, list] of Object.entries(src.tags as Record<string, unknown>)) {
      if (Array.isArray(list)) {
        const clean = list
          .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
          .map((t) => t.trim());
        if (clean.length > 0) nextTags[k.toLowerCase()] = clean;
      }
    }
    base.tags = nextTags;
  }
  if (src.expandedFolders && typeof src.expandedFolders === "object") {
    const exp: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(src.expandedFolders as Record<string, unknown>)) {
      exp[k] = Boolean(v);
    }
    base.expandedFolders = exp;
  }

  if (typeof src.includeNested === "boolean") base.includeNested = src.includeNested;
  if (typeof src.view === "string" && VALID_VIEWS.has(src.view as ViewMode)) {
    base.view = src.view as ViewMode;
  }
  if (typeof src.cardSize === "number" && isFinite(src.cardSize)) {
    base.cardSize = Math.max(116, Math.min(260, Math.round(src.cardSize)));
  }
  if (typeof src.sort === "string" && VALID_SORTS.has(src.sort as SortMode)) {
    base.sort = src.sort as SortMode;
  }
  if (typeof src.volume === "number" && isFinite(src.volume)) {
    base.volume = Math.max(0, Math.min(200, Math.round(src.volume)));
  }
  if (typeof src.pitch === "number" && isFinite(src.pitch)) {
    base.pitch = Math.max(-12, Math.min(12, Math.round(src.pitch)));
  }
  if (typeof src.reverse === "boolean") base.reverse = src.reverse;
  if (typeof src.loopAudio === "boolean") base.loopAudio = src.loopAudio;
  if (typeof src.withAudio === "boolean") base.withAudio = src.withAudio;
  if (src.batchLayout === "stacked" || src.batchLayout === "sequential") {
    base.batchLayout = src.batchLayout;
  }

  // Legacy prototype fields -> v2 settings
  if (typeof src.autoPlay === "boolean") {
    base.settings.hoverMode = src.autoPlay ? "scrub" : "off";
  }
  if (typeof src.freeTrack === "boolean") {
    base.settings.useFreeTrack = src.freeTrack;
  }

  // Nested v2 settings override legacy fields if present
  if (src.settings && typeof src.settings === "object") {
    const s = src.settings as Record<string, unknown>;
    if (s.hoverMode === "scrub" || s.hoverMode === "loop" || s.hoverMode === "off") {
      base.settings.hoverMode = s.hoverMode;
    }
    if (typeof s.hoverDelayMs === "number" && isFinite(s.hoverDelayMs)) {
      base.settings.hoverDelayMs = Math.max(0, Math.min(400, Math.round(s.hoverDelayMs)));
    }
    if (typeof s.hoverVideoAudio === "boolean") base.settings.hoverVideoAudio = s.hoverVideoAudio;
    if (typeof s.autoGeneratePreviews === "boolean") base.settings.autoGeneratePreviews = s.autoGeneratePreviews;
    if (s.insertMode === "overwrite" || s.insertMode === "ripple") base.settings.insertMode = s.insertMode;
    if (typeof s.useFreeTrack === "boolean") base.settings.useFreeTrack = s.useFreeTrack;
    if (s.frameScale === "none" || s.frameScale === "fit" || s.frameScale === "fill") {
      base.settings.frameScale = s.frameScale;
    }
    if (s.binMode === "mirror" || s.binMode === "flat") base.settings.binMode = s.binMode;
    if (typeof s.bakeAudioEffects === "boolean") base.settings.bakeAudioEffects = s.bakeAudioEffects;
    if (typeof s.maxCacheMB === "number" && isFinite(s.maxCacheMB)) {
      base.settings.maxCacheMB = Math.max(100, Math.min(8192, Math.round(s.maxCacheMB)));
    }
  }

  return base;
}

export function buildStoragePaths(nb: NodeBridge, pointerPath: string, dataDir: string): StoragePaths {
  const mediaCacheDir = nb.path.join(dataDir, "cache");
  return {
    pointerPath,
    dataDir,
    statePath: nb.path.join(dataDir, "state.json"),
    cachePath: nb.path.join(dataDir, "index-cache.json"),
    mediaCacheDir,
    thumbsDir: nb.path.join(mediaCacheDir, "thumbs"),
    waveformsDir: nb.path.join(mediaCacheDir, "waveforms"),
    proxiesDir: nb.path.join(mediaCacheDir, "proxies"),
    rendersDir: nb.path.join(dataDir, "renders")
  };
}

function stripUtf8Bom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function resolveStoragePaths(nbOverride?: NodeBridge | null): StoragePaths | null {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  if (!nb) return null;

  const defaultDir = getDefaultAppDataDir(nb);
  const pointerPath = nb.path.join(defaultDir, "config.json");
  let dataDir = defaultDir;

  try {
    if (nb.fs.existsSync(pointerPath)) {
      const raw = stripUtf8Bom(nb.fs.readFileSync(pointerPath, "utf8"));
      const cfg = JSON.parse(raw) as { dataDir?: string };
      if (cfg && typeof cfg.dataDir === "string" && cfg.dataDir.trim().length > 0) {
        dataDir = cfg.dataDir.trim();
      }
    }
  } catch {
    // fallback cleanly to default OS app data dir
  }

  return buildStoragePaths(nb, pointerPath, dataDir);
}

export function loadPersistedState(paths: StoragePaths | null, nbOverride?: NodeBridge | null): AppState {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  if (!nb || !paths) return createDefaultState();
  try {
    if (nb.fs.existsSync(paths.statePath)) {
      const raw = JSON.parse(stripUtf8Bom(nb.fs.readFileSync(paths.statePath, "utf8")));
      return migrateStateData(raw);
    }
  } catch {
    // corrupt state file -> safe default
  }
  return createDefaultState();
}

export function serializeStateForDisk(state: AppState): string {
  return JSON.stringify(
    {
      version: STATE_SCHEMA_VERSION,
      folders: state.folders,
      favorites: state.favorites,
      recent: state.recent.slice(0, MAX_RECENT_ITEMS),
      collections: state.collections,
      tags: state.tags,
      expandedFolders: state.expandedFolders,
      includeNested: state.includeNested,
      view: state.view,
      cardSize: state.cardSize,
      sort: state.sort,
      volume: state.volume,
      pitch: state.pitch,
      reverse: state.reverse,
      loopAudio: state.loopAudio,
      withAudio: state.withAudio,
      batchLayout: state.batchLayout,
      settings: state.settings
    },
    null,
    2
  );
}

export function savePersistedState(
  paths: StoragePaths | null,
  state: AppState,
  nbOverride?: NodeBridge | null
): boolean {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  if (!nb || !paths) return false;
  try {
    ensureDirSync(nb, paths.dataDir);
    nb.fs.writeFileSync(paths.statePath, serializeStateForDisk(state), "utf8");
    return true;
  } catch {
    return false;
  }
}

export function changeStorageDataDir(
  currentPaths: StoragePaths | null,
  nextDataDir: string,
  state: AppState,
  nbOverride?: NodeBridge | null
): StoragePaths | null {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  if (!nb || !currentPaths || !nextDataDir.trim()) return currentPaths;

  const trimmed = nextDataDir.trim();
  ensureDirSync(nb, nb.path.dirname(currentPaths.pointerPath));
  ensureDirSync(nb, trimmed);

  // Persist pointer config (tiny ~60 byte file in standard OS app data dir)
  nb.fs.writeFileSync(
    currentPaths.pointerPath,
    JSON.stringify({ dataDir: trimmed }, null, 2),
    "utf8"
  );

  const nextPaths = buildStoragePaths(nb, currentPaths.pointerPath, trimmed);

  // Write current state to the new storage directory so nothing is lost
  savePersistedState(nextPaths, state, nb);

  // Copy index cache if present and destination has none yet
  try {
    if (
      currentPaths.cachePath !== nextPaths.cachePath &&
      nb.fs.existsSync(currentPaths.cachePath) &&
      !nb.fs.existsSync(nextPaths.cachePath)
    ) {
      nb.fs.copyFileSync(currentPaths.cachePath, nextPaths.cachePath);
    }
  } catch {
    // non-fatal; scanner will rebuild automatically
  }

  return nextPaths;
}
