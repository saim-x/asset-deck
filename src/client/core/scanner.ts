import type * as FsType from "node:fs";
import type { AssetItem, AssetKind, FolderMeta, FolderNode } from "../types";
import { ensureDirSync, getNodeBridge, type NodeBridge } from "./platform";
import type { StoragePaths } from "../state/config";

// Universal Premiere Pro media format registries (zero silent omissions on unusual packs)
export const AUDIO_EXT = new Set([
  ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".flac", ".aif", ".aiff", ".opus",
  ".wma", ".amr", ".ac3", ".mka", ".caf", ".au", ".m4b", ".m4r", ".alac", ".wv", ".ape", ".mp2"
]);

export const NATIVE_BROWSER_AUDIO_EXT = new Set([
  ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".flac", ".opus", ".m4b", ".m4r"
]);

export const VIDEO_EXT = new Set([
  ".mp4", ".mov", ".wmv", ".avi", ".mkv", ".webm", ".mxf", ".m4v",
  ".flv", ".f4v", ".ts", ".mts", ".m2ts", ".mpg", ".mpeg", ".vob",
  ".3gp", ".3g2", ".ogv", ".asf", ".divx", ".rmvb", ".r3d", ".braw", ".dng", ".gifv"
]);

export const PLAYABLE_VIDEO_EXT = new Set([
  ".mp4", ".mov", ".webm", ".mkv", ".m4v", ".ogv"
]);

export const IMAGE_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".svg",
  ".avif", ".jfif", ".ico", ".heic", ".heif", ".psd", ".ai", ".eps", ".tga", ".exr", ".dpx", ".hdr"
]);

export const NATIVE_BROWSER_IMAGE_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".avif", ".jfif", ".ico"
]);

export const PREVIEW_FOLDER_NAME = "_Mister Horse Previews";
const IGNORED_DIRS = new Set([PREVIEW_FOLDER_NAME, ".git", "node_modules", "__MACOSX", ".Trash"]);
const FOLDER_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function classifyExtension(ext: string): AssetKind | "" {
  const e = ext.toLowerCase();
  if (AUDIO_EXT.has(e)) return "audio";
  if (VIDEO_EXT.has(e)) return "video";
  if (IMAGE_EXT.has(e)) return "image";
  return "";
}

/**
 * Mister Horse stores video previews as 10-frame vertical sprite sheets (e.g. 320x1800, ANIM=False).
 * Asset Deck's ffmpeg thumbnailer also generates multi-frame vertical sprite sheets for .wmv/.avi/.mxf/etc.
 */
export function isVerticalSpriteSheet(naturalWidth: number, naturalHeight: number): boolean {
  return naturalWidth > 0 && naturalHeight > 0 && naturalHeight / naturalWidth > 3.2;
}

export function getSpriteFrameCount(naturalWidth: number, naturalHeight: number): number {
  if (!isVerticalSpriteSheet(naturalWidth, naturalHeight)) return 1;
  // Standard 16:9 frames stacked vertically: each frame height = naturalWidth * 9/16
  const est = Math.round(naturalHeight / (naturalWidth * (9 / 16)));
  return Math.max(2, Math.min(24, est || 10));
}

export function getSpriteTranslatePercent(fraction: number, frameCount = 10): number {
  const clamped = Math.max(0, Math.min(0.9999, fraction));
  const frameIdx = Math.min(frameCount - 1, Math.floor(clamped * frameCount));
  return frameIdx === 0 ? 0 : -(frameIdx * (100 / frameCount));
}

export function computeIndexSignature(items: AssetItem[], folderCount: number): string {
  let sum = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    sum = (sum * 31 + it.key.length + (it.size & 0xffff) + (Math.floor(it.mtime / 1000) & 0xffff)) | 0;
  }
  return items.length + ":" + folderCount + ":" + sum;
}

function buildAssetItem(
  nb: NodeBridge,
  root: string,
  rootName: string,
  rootIdx: number,
  full: string,
  fileName: string,
  ext: string,
  kind: AssetKind,
  size: number,
  mtime: number,
  previewMap: Map<string, string>
): AssetItem {
  const rel = nb.path.relative(root, full);
  const relPosix = rel.split(nb.path.sep).join("/");
  const relParts = relPosix.split("/");
  const dirParts = relParts.slice(0, -1);
  const dirRel = dirParts.join("/");
  const topSub = dirParts.length > 0 ? dirParts[0]! : "";
  const relLower = relPosix.toLowerCase();

  let poster = "";
  let anim = "";
  if (kind === "audio") {
    poster = previewMap.get(relLower + ".png") || "";
  } else if (kind === "video") {
    anim = previewMap.get(relLower + ".webp") || "";
    poster = previewMap.get(relLower + ".jpg") || previewMap.get(relLower + ".png") || anim || "";
  } else if (kind === "image") {
    // Only point <img> directly at browser-native image formats; exotic images (.psd/.tga/.heic/.tif/.exr)
    // leave poster empty (unless pre-rendered) so MediaCacheManager generates a crisp WebP/JPEG thumb.
    poster =
      previewMap.get(relLower + ".jpg") ||
      previewMap.get(relLower + ".png") ||
      (NATIVE_BROWSER_IMAGE_EXT.has(ext) ? full : "");
  }

  const key = full.toLowerCase();
  const displayName = fileName.slice(0, fileName.length - ext.length);
  const folderLabel = dirParts.length > 0 ? dirParts.join(" / ") : rootName;

  return {
    key,
    path: full,
    name: displayName,
    fileName,
    ext,
    kind,
    rootIdx,
    rootName,
    dirRel,
    topSub,
    folderLabel,
    binParts: [rootName].concat(dirParts),
    size,
    mtime,
    poster,
    anim,
    searchHay: (displayName + " " + folderLabel + " " + ext).toLowerCase()
  };
}

function walkDirSync(nb: NodeBridge, dir: string, onFile: (full: string, fileName: string) => void): void {
  let entries: FsType.Dirent[];
  try {
    entries = nb.fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (let i = 0; i < entries.length; i++) {
    const ent = entries[i]!;
    if (ent.name.startsWith("._")) continue; // macOS AppleDouble metadata files
    const full = nb.path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (IGNORED_DIRS.has(ent.name)) continue;
      walkDirSync(nb, full, onFile);
    } else if (ent.isFile()) {
      onFile(full, ent.name);
    }
  }
}

function indexPreviewsSync(nb: NodeBridge, previewRoot: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!nb.fs.existsSync(previewRoot)) return map;

  function walkPrev(dir: string, relPrefix: string): void {
    let entries: FsType.Dirent[];
    try {
      entries = nb.fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (let i = 0; i < entries.length; i++) {
      const ent = entries[i]!;
      const full = nb.path.join(dir, ent.name);
      const rel = relPrefix ? relPrefix + "/" + ent.name : ent.name;
      if (ent.isDirectory()) {
        walkPrev(full, rel);
      } else if (ent.isFile()) {
        map.set(rel.toLowerCase(), full);
      }
    }
  }

  walkPrev(previewRoot, "");
  return map;
}

export interface ScanResult {
  items: AssetItem[];
  folderMeta: FolderMeta[];
  signature: string;
}

export interface AsyncScanOptions {
  signal?: { aborted: boolean };
  onProgress?: (scannedCount: number) => void;
}

export function scanFoldersSync(folders: string[], nbOverride?: NodeBridge | null): ScanResult {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  const items: AssetItem[] = [];
  const meta: FolderMeta[] = [];

  if (!nb) {
    return { items, folderMeta: meta, signature: "0:0:0" };
  }

  for (let fi = 0; fi < folders.length; fi++) {
    const root = folders[fi]!;
    const rootName = nb.path.basename(root) || root;
    const rootEntry: FolderMeta = {
      root,
      name: rootName,
      count: 0,
      missing: false,
      audio: 0,
      video: 0,
      image: 0
    };

    if (!nb.fs.existsSync(root)) {
      rootEntry.missing = true;
      meta.push(rootEntry);
      continue;
    }

    const previewMap = indexPreviewsSync(nb, nb.path.join(root, PREVIEW_FOLDER_NAME));

    walkDirSync(nb, root, (full, fileName) => {
      const ext = nb.path.extname(fileName).toLowerCase();
      const kind = classifyExtension(ext);
      if (!kind) return;

      let size = 0;
      let mtime = 0;
      try {
        const st = nb.fs.statSync(full);
        size = st.size;
        mtime = st.mtimeMs;
      } catch {
        // ignore transient file race
      }

      const item = buildAssetItem(
        nb,
        root,
        rootName,
        fi,
        full,
        fileName,
        ext,
        kind,
        size,
        mtime,
        previewMap
      );
      items.push(item);
      rootEntry.count++;
      rootEntry[kind]++;
    });

    meta.push(rootEntry);
  }

  return {
    items,
    folderMeta: meta,
    signature: computeIndexSignature(items, folders.length)
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function indexPreviewsAsync(
  nb: NodeBridge,
  previewRoot: string,
  signal?: { aborted: boolean }
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const stack: Array<{ dir: string; prefix: string }> = [{ dir: previewRoot, prefix: "" }];
  let ops = 0;

  while (stack.length > 0) {
    if (signal?.aborted) return map;
    const cur = stack.pop()!;
    let entries: FsType.Dirent[];
    try {
      entries = await nb.fs.promises.readdir(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (let i = 0; i < entries.length; i++) {
      const ent = entries[i]!;
      const full = nb.path.join(cur.dir, ent.name);
      const rel = cur.prefix ? cur.prefix + "/" + ent.name : ent.name;
      if (ent.isDirectory()) {
        stack.push({ dir: full, prefix: rel });
      } else if (ent.isFile()) {
        map.set(rel.toLowerCase(), full);
      }
      if ((++ops & 255) === 0) {
        await yieldToEventLoop();
      }
    }
  }
  return map;
}

/**
 * Non-blocking chunked async folder scanner built for 10,000–500,000+ asset libraries
 * on spinning HDDs and NAS drives. Yields periodically to the UI thread so Premiere Pro
 * and Asset Deck stay responsive throughout indexing.
 */
export async function scanFoldersAsync(
  folders: string[],
  opts?: AsyncScanOptions,
  nbOverride?: NodeBridge | null
): Promise<ScanResult | null> {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  const items: AssetItem[] = [];
  const meta: FolderMeta[] = [];

  if (!nb) {
    return { items, folderMeta: meta, signature: "0:0:0" };
  }

  const signal = opts?.signal;
  const STAT_BATCH = 24;
  let lastProgressReport = 0;

  for (let fi = 0; fi < folders.length; fi++) {
    if (signal?.aborted) return null;
    const root = folders[fi]!;
    const rootName = nb.path.basename(root) || root;
    const rootEntry: FolderMeta = {
      root,
      name: rootName,
      count: 0,
      missing: false,
      audio: 0,
      video: 0,
      image: 0
    };

    try {
      await nb.fs.promises.access(root);
    } catch {
      rootEntry.missing = true;
      meta.push(rootEntry);
      continue;
    }

    const previewMap = await indexPreviewsAsync(
      nb,
      nb.path.join(root, PREVIEW_FOLDER_NAME),
      signal
    );
    if (signal?.aborted) return null;

    const dirStack: string[] = [root];
    const pendingStat: Array<{ full: string; fileName: string; ext: string; kind: AssetKind }> = [];

    const flushStatBatch = async (): Promise<void> => {
      if (pendingStat.length === 0) return;
      const batch = pendingStat.splice(0, pendingStat.length);
      const stats = await Promise.all(
        batch.map((entry) =>
          nb.fs.promises
            .stat(entry.full)
            .then((st) => ({ size: st.size, mtime: st.mtimeMs }))
            .catch(() => ({ size: 0, mtime: 0 }))
        )
      );
      for (let i = 0; i < batch.length; i++) {
        const entry = batch[i]!;
        const st = stats[i]!;
        const item = buildAssetItem(
          nb,
          root,
          rootName,
          fi,
          entry.full,
          entry.fileName,
          entry.ext,
          entry.kind,
          st.size,
          st.mtime,
          previewMap
        );
        items.push(item);
        rootEntry.count++;
        rootEntry[entry.kind]++;
      }
      if (opts?.onProgress && items.length - lastProgressReport >= 500) {
        lastProgressReport = items.length;
        opts.onProgress(items.length);
      }
      await yieldToEventLoop();
    };

    while (dirStack.length > 0) {
      if (signal?.aborted) return null;
      const dir = dirStack.pop()!;
      let entries: FsType.Dirent[];
      try {
        entries = await nb.fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      // Push directories in reverse so traversal order matches deterministic DFS
      const subDirs: string[] = [];
      for (let i = 0; i < entries.length; i++) {
        const ent = entries[i]!;
        if (ent.name.startsWith("._")) continue;
        const full = nb.path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (IGNORED_DIRS.has(ent.name)) continue;
          subDirs.push(full);
        } else if (ent.isFile()) {
          const ext = nb.path.extname(ent.name).toLowerCase();
          const kind = classifyExtension(ext);
          if (!kind) continue;
          pendingStat.push({ full, fileName: ent.name, ext, kind });
          if (pendingStat.length >= STAT_BATCH) {
            await flushStatBatch();
            if (signal?.aborted) return null;
          }
        }
      }
      for (let i = subDirs.length - 1; i >= 0; i--) {
        dirStack.push(subDirs[i]!);
      }
    }

    await flushStatBatch();
    meta.push(rootEntry);
  }

  if (signal?.aborted) return null;
  return {
    items,
    folderMeta: meta,
    signature: computeIndexSignature(items, folders.length)
  };
}

interface BuildNode extends FolderNode {
  childrenMap?: Map<string, BuildNode>;
}

export function buildFolderTrees(
  folderMeta: FolderMeta[],
  items: AssetItem[]
): Map<string, FolderNode> {
  const nodeByScope = new Map<string, FolderNode>();

  folderMeta.forEach((fm, idx) => {
    const rootNode: BuildNode = {
      rootIdx: idx,
      dirRel: "",
      name: fm.name,
      directCount: 0,
      totalCount: 0,
      audio: 0,
      video: 0,
      image: 0,
      children: [],
      childrenMap: new Map()
    };
    fm.tree = rootNode;
    nodeByScope.set("dir:" + idx + ":", rootNode);
  });

  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const fm = folderMeta[it.rootIdx];
    if (!fm || !fm.tree) continue;
    let cur = fm.tree as BuildNode;
    cur.totalCount++;
    cur[it.kind]++;

    if (it.dirRel) {
      const parts = it.dirRel.split("/");
      let acc = "";
      for (let p = 0; p < parts.length; p++) {
        const seg = parts[p]!;
        acc = acc ? acc + "/" + seg : seg;
        let child = cur.childrenMap!.get(seg);
        if (!child) {
          child = {
            rootIdx: it.rootIdx,
            dirRel: acc,
            name: seg,
            directCount: 0,
            totalCount: 0,
            audio: 0,
            video: 0,
            image: 0,
            children: [],
            childrenMap: new Map()
          };
          cur.childrenMap!.set(seg, child);
          nodeByScope.set("dir:" + it.rootIdx + ":" + acc, child);
        }
        cur = child;
        cur.totalCount++;
        cur[it.kind]++;
      }
    }
    cur.directCount++;
  }

  function finalize(node: BuildNode): void {
    const map = node.childrenMap;
    node.children = map
      ? Array.from(map.values()).sort((a, b) => FOLDER_COLLATOR.compare(a.name, b.name))
      : [];
    delete node.childrenMap;
    for (let i = 0; i < node.children.length; i++) {
      finalize(node.children[i] as BuildNode);
    }
  }

  folderMeta.forEach((fm) => {
    if (fm.tree) {
      finalize(fm.tree as BuildNode);
      fm.count = fm.tree.totalCount;
      fm.audio = fm.tree.audio;
      fm.video = fm.tree.video;
      fm.image = fm.tree.image;
    }
  });

  return nodeByScope;
}

function serializeIndexPayload(
  folders: string[],
  folderMeta: FolderMeta[],
  items: AssetItem[]
): string {
  const cleanMeta = folderMeta.map((fm) => ({
    root: fm.root,
    name: fm.name,
    count: fm.count,
    missing: fm.missing,
    audio: fm.audio,
    video: fm.video,
    image: fm.image
  }));
  const cleanItems = items.map((it) => {
    if (!it.peaks && !it.cachedThumb) return it;
    const copy = { ...it };
    delete copy.peaks;
    delete copy.cachedThumb;
    return copy;
  });
  return JSON.stringify({ folders, folderMeta: cleanMeta, items: cleanItems });
}

export function saveIndexCache(
  paths: StoragePaths | null,
  folders: string[],
  folderMeta: FolderMeta[],
  items: AssetItem[],
  nbOverride?: NodeBridge | null
): void {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  if (!nb || !paths) return;
  try {
    ensureDirSync(nb, paths.dataDir);
    nb.fs.writeFileSync(
      paths.cachePath,
      serializeIndexPayload(folders, folderMeta, items),
      "utf8"
    );
  } catch {
    // non-fatal
  }
}

export function saveIndexCacheAsync(
  paths: StoragePaths | null,
  folders: string[],
  folderMeta: FolderMeta[],
  items: AssetItem[],
  nbOverride?: NodeBridge | null
): Promise<void> {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  if (!nb || !paths) return Promise.resolve();
  try {
    ensureDirSync(nb, paths.dataDir);
    const payload = serializeIndexPayload(folders, folderMeta, items);
    return nb.fs.promises.writeFile(paths.cachePath, payload, "utf8").catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

export function loadIndexCache(
  paths: StoragePaths | null,
  expectedFolders: string[],
  nbOverride?: NodeBridge | null
): ScanResult | null {
  const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
  if (!nb || !paths || !nb.fs.existsSync(paths.cachePath)) return null;
  try {
    const rawText = nb.fs.readFileSync(paths.cachePath, "utf8");
    const data = JSON.parse(rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText) as {
      folders?: unknown;
      folderMeta?: unknown;
      items?: unknown;
    };
    if (
      Array.isArray(data.folders) &&
      JSON.stringify(data.folders) === JSON.stringify(expectedFolders) &&
      Array.isArray(data.items) &&
      Array.isArray(data.folderMeta)
    ) {
      const items = data.items as AssetItem[];
      const folderMeta = data.folderMeta as FolderMeta[];
      if (items.length > 0 && typeof items[0]!.dirRel !== "string") return null;
      return {
        items,
        folderMeta,
        signature: computeIndexSignature(items, expectedFolders.length)
      };
    }
  } catch {
    // corrupt cache -> rescan cleanly
  }
  return null;
}

/**
 * Zero-polling live OS filesystem watcher with debounce and error resilience.
 */
export class FolderWatcher {
  private watchers: FsType.FSWatcher[] = [];
  private debounceTimer = 0;

  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = 0;
    }
    for (let i = 0; i < this.watchers.length; i++) {
      try {
        this.watchers[i]!.close();
      } catch {
        // ignore
      }
    }
    this.watchers = [];
  }

  start(folders: string[], onChange: () => void, nbOverride?: NodeBridge | null): void {
    this.stop();
    const nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
    if (!nb || typeof nb.fs.watch !== "function") return;

    const trigger = () => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = window.setTimeout(() => {
        this.debounceTimer = 0;
        onChange();
      }, 360);
    };

    for (let i = 0; i < folders.length; i++) {
      const dir = folders[i]!;
      try {
        if (!nb.fs.existsSync(dir)) continue;
        const watcher = nb.fs.watch(dir, { recursive: true }, (_evt, filename) => {
          if (filename && String(filename).indexOf(PREVIEW_FOLDER_NAME) !== -1) return;
          trigger();
        });
        watcher.on("error", () => {});
        this.watchers.push(watcher);
      } catch {
        // Fallback: watch root non-recursively if OS lacks recursive support
        try {
          const fallbackWatcher = nb.fs.watch(dir, () => trigger());
          fallbackWatcher.on("error", () => {});
          this.watchers.push(fallbackWatcher);
        } catch {
          // ignore unwatched path
        }
      }
    }
  }
}
