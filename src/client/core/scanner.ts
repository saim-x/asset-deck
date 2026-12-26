import type * as FsType from "node:fs";
import type { AssetItem, AssetKind, FolderMeta, FolderNode } from "../types";
import { ensureDirSync, getNodeBridge, type NodeBridge } from "./platform";
import type { StoragePaths } from "../state/config";

export const AUDIO_EXT = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".aif", ".aiff", ".opus"]);
export const VIDEO_EXT = new Set([".mp4", ".mov", ".wmv", ".avi", ".mkv", ".webm", ".mxf", ".m4v"]);
export const PLAYABLE_VIDEO_EXT = new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v"]);
export const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".svg"]);

export const PREVIEW_FOLDER_NAME = "_Mister Horse Previews";
const IGNORED_DIRS = new Set([PREVIEW_FOLDER_NAME, ".git", "node_modules", "__MACOSX", ".Trash"]);

export function classifyExtension(ext: string): AssetKind | "" {
  const e = ext.toLowerCase();
  if (AUDIO_EXT.has(e)) return "audio";
  if (VIDEO_EXT.has(e)) return "video";
  if (IMAGE_EXT.has(e)) return "image";
  return "";
}

/**
 * Mister Horse stores video previews as 10-frame vertical sprite sheets (e.g. 320x1800, ANIM=False).
 */
export function isVerticalSpriteSheet(naturalWidth: number, naturalHeight: number): boolean {
  return naturalWidth > 0 && naturalHeight > 0 && naturalHeight / naturalWidth > 4;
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

      const rel = nb.path.relative(root, full);
      const relPosix = rel.split(nb.path.sep).join("/");
      const relParts = relPosix.split("/");
      const dirParts = relParts.slice(0, -1);
      const dirRel = dirParts.join("/");
      const topSub = dirParts.length > 0 ? dirParts[0]! : "";
      const relLower = relPosix.toLowerCase();

      let size = 0;
      let mtime = 0;
      try {
        const st = nb.fs.statSync(full);
        size = st.size;
        mtime = st.mtimeMs;
      } catch {
        // ignore transient file race
      }

      let poster = "";
      let anim = "";
      if (kind === "audio") {
        poster = previewMap.get(relLower + ".png") || "";
      } else if (kind === "video") {
        anim = previewMap.get(relLower + ".webp") || "";
        poster = previewMap.get(relLower + ".jpg") || previewMap.get(relLower + ".png") || anim || "";
      } else if (kind === "image") {
        poster = full;
      }

      const key = full.toLowerCase();
      const displayName = fileName.slice(0, fileName.length - ext.length);
      const folderLabel = dirParts.length > 0 ? dirParts.join(" / ") : rootName;

      items.push({
        key,
        path: full,
        name: displayName,
        fileName,
        ext,
        kind,
        rootIdx: fi,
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
      });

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
    node.children = map ? Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name)) : [];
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
    // Strip ephemeral large arrays/tree cycles before writing lightweight index cache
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
    nb.fs.writeFileSync(
      paths.cachePath,
      JSON.stringify({ folders, folderMeta: cleanMeta, items: cleanItems }),
      "utf8"
    );
  } catch {
    // non-fatal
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
      }, 280);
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
