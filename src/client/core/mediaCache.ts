import type { AssetItem, CacheStats } from "../types";
import type { StoragePaths } from "../state/config";
import { ensureDirSync, getNodeBridge, hashString, toFileUrl, type NodeBridge } from "./platform";
import { PLAYABLE_VIDEO_EXT } from "./scanner";
import { DEFAULT_WAVEFORM_BINS, extractPeaksFromAudioBuffer } from "./waveform";
import { UNCOMPRESSED_AUDIO_EXT } from "./audioEngine";

export const MAX_BG_COMPRESSED_AUDIO_BYTES = 4 * 1024 * 1024;    // 4 MB MP3/OGG/M4A (~3-4 min max)
export const MAX_BG_UNCOMPRESSED_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MB WAV/AIFF (~1.1 min max)
export const MAX_BG_VIDEO_BYTES = 250 * 1024 * 1024;             // 250 MB max for auto video thumb
const MAX_QUEUE_LENGTH = 36;
const AUDIO_JOB_COOLDOWN_MS = 180;
const VIDEO_JOB_COOLDOWN_MS = 280;
const DECODE_CTX_RECYCLE_COUNT = 12;

export interface CacheMetaEntry {
  key: string;
  kind: "thumb" | "waveform";
  relFile: string;
  bytes: number;
  atime: number;
  duration?: number;
  width?: number;
  height?: number;
}

export function makeMediaCacheKey(item: Pick<AssetItem, "key" | "size" | "mtime">): string {
  return hashString(item.key + "|" + item.size + "|" + Math.floor(item.mtime || 0));
}

/**
 * Pure safety gate determining whether an asset may be decoded in the background queue.
 * Prevents multi-GB PCM OOM spikes on long compressed MP3s (e.g. 40 MB–1 GB extended tracks)
 * and avoids redundant decoding when a _Mister Horse Previews image already exists.
 */
export function isEligibleForBackgroundCache(
  item: Pick<AssetItem, "kind" | "ext" | "size" | "poster" | "cachedThumb" | "peaks">
): boolean {
  if (!item || item.size <= 0) return false;

  if (item.kind === "audio") {
    if (item.peaks && item.peaks.length > 0) return false;
    if (item.poster) return false; // Existing preview PNG is already instant; decode only on explicit play
    const ext = (item.ext || "").toLowerCase();
    const limit = UNCOMPRESSED_AUDIO_EXT.has(ext)
      ? MAX_BG_UNCOMPRESSED_AUDIO_BYTES
      : MAX_BG_COMPRESSED_AUDIO_BYTES;
    return item.size <= limit;
  }

  if (item.kind === "video") {
    if (item.poster || item.cachedThumb) return false;
    return item.size <= MAX_BG_VIDEO_BYTES;
  }

  return false;
}

/**
 * Pure LRU eviction planner: given cache entries and a byte cap, returns keys to evict
 * (oldest `atime` first) until total bytes fit within `maxBytes`.
 */
export function planLruEviction(
  entries: CacheMetaEntry[],
  maxBytes: number
): CacheMetaEntry[] {
  if (maxBytes <= 0) return entries.slice();
  let total = 0;
  for (let i = 0; i < entries.length; i++) total += entries[i]!.bytes;
  if (total <= maxBytes) return [];

  const sorted = entries.slice().sort((a, b) => a.atime - b.atime);
  const evict: CacheMetaEntry[] = [];
  for (let i = 0; i < sorted.length && total > maxBytes; i++) {
    const e = sorted[i]!;
    evict.push(e);
    total -= e.bytes;
  }
  return evict;
}

function stripBom(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

function getDirStats(nb: NodeBridge, dir: string): { bytes: number; count: number } {
  if (!nb.fs.existsSync(dir)) return { bytes: 0, count: 0 };
  let bytes = 0;
  let count = 0;
  try {
    const entries = nb.fs.readdirSync(dir, { withFileTypes: true });
    for (let i = 0; i < entries.length; i++) {
      const ent = entries[i]!;
      if (!ent.isFile()) continue;
      try {
        const st = nb.fs.statSync(nb.path.join(dir, ent.name));
        bytes += st.size;
        count++;
      } catch {
        // ignore race
      }
    }
  } catch {
    // ignore
  }
  return { bytes, count };
}

function clearDirectoryFiles(nb: NodeBridge, dir: string): void {
  if (!nb.fs.existsSync(dir)) return;
  try {
    const entries = nb.fs.readdirSync(dir, { withFileTypes: true });
    for (let i = 0; i < entries.length; i++) {
      const ent = entries[i]!;
      if (!ent.isFile()) continue;
      try {
        nb.fs.unlinkSync(nb.path.join(dir, ent.name));
      } catch {
        // ignore locked files
      }
    }
  } catch {
    // ignore
  }
}

export class MediaCacheManager {
  private paths: StoragePaths | null;
  private nb: NodeBridge | null;
  private meta = new Map<string, CacheMetaEntry>();
  private peaksMemory = new Map<string, number[]>();
  private failedHashes = new Set<string>();
  private queue: AssetItem[] = [];
  private queuedHashes = new Set<string>();
  private running = false;
  private paused = false;
  private enabled = true;
  private maxCacheMB = 500;
  private saveMetaTimer = 0;
  private ffmpegProbePromise: Promise<boolean> | null = null;
  private decodeCtx: AudioContext | null = null;
  private decodeOpsSinceRecycle = 0;
  private decodeIdleTimer = 0;
  private sharedThumbCanvas: HTMLCanvasElement | null = null;
  private onItemUpdated?: (item: AssetItem) => void;

  constructor(paths: StoragePaths | null, onItemUpdated?: (item: AssetItem) => void, nbOverride?: NodeBridge | null) {
    this.paths = paths;
    this.nb = nbOverride !== undefined ? nbOverride : getNodeBridge();
    this.onItemUpdated = onItemUpdated;
    this.loadMetaIndex();
  }

  updateConfig(paths: StoragePaths | null, opts: { enabled: boolean; maxCacheMB: number }): void {
    const dirChanged = paths?.mediaCacheDir !== this.paths?.mediaCacheDir;
    this.paths = paths;
    this.enabled = opts.enabled;
    this.maxCacheMB = opts.maxCacheMB;
    if (dirChanged) {
      this.meta.clear();
      this.peaksMemory.clear();
      this.loadMetaIndex();
    }
    this.enforceSizeCap();
    if (this.enabled && !this.paused) {
      this.pump();
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused && this.enabled) {
      this.pump();
    }
  }

  private getMetaPath(): string {
    if (!this.nb || !this.paths) return "";
    return this.nb.path.join(this.paths.mediaCacheDir, "meta.json");
  }

  private loadMetaIndex(): void {
    const mp = this.getMetaPath();
    if (!this.nb || !mp || !this.nb.fs.existsSync(mp)) return;
    try {
      const raw = JSON.parse(stripBom(this.nb.fs.readFileSync(mp, "utf8"))) as CacheMetaEntry[];
      if (Array.isArray(raw)) {
        for (let i = 0; i < raw.length; i++) {
          const e = raw[i];
          if (e && typeof e.key === "string" && typeof e.relFile === "string") {
            this.meta.set(e.key, e);
          }
        }
      }
    } catch {
      // corrupt meta -> rebuild lazily
    }
  }

  private scheduleSaveMeta(): void {
    if (!this.nb || !this.paths) return;
    if (this.saveMetaTimer) clearTimeout(this.saveMetaTimer);
    this.saveMetaTimer = window.setTimeout(() => {
      this.saveMetaTimer = 0;
      this.flushMetaSync();
    }, 1200);
  }

  flushMetaSync(): void {
    const mp = this.getMetaPath();
    if (!this.nb || !this.paths || !mp) return;
    try {
      ensureDirSync(this.nb, this.paths.mediaCacheDir);
      const arr = Array.from(this.meta.values());
      this.nb.fs.writeFileSync(mp, JSON.stringify(arr), "utf8");
    } catch {
      // non-fatal
    }
  }

  hydrateItems(items: AssetItem[]): void {
    if (!this.nb || !this.paths) return;
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!;
      const hash = makeMediaCacheKey(it);
      const entry = this.meta.get(hash);
      if (!entry) continue;
      if (typeof entry.duration === "number") it.duration = entry.duration;
      if (typeof entry.width === "number") it.width = entry.width;
      if (typeof entry.height === "number") it.height = entry.height;
      if (entry.kind === "thumb" && !it.poster) {
        const full = this.nb.path.join(this.paths.mediaCacheDir, entry.relFile);
        if (this.nb.fs.existsSync(full)) {
          it.cachedThumb = full;
        }
      }
    }
  }

  getPeaksSync(item: AssetItem): number[] | null {
    if (item.peaks && item.peaks.length > 0) return item.peaks;
    const hash = makeMediaCacheKey(item);
    const cached = this.peaksMemory.get(hash);
    if (cached) {
      item.peaks = cached;
      return cached;
    }
    if (!this.nb || !this.paths) return null;
    const entry = this.meta.get(hash);
    if (!entry || entry.kind !== "waveform") return null;
    const full = this.nb.path.join(this.paths.mediaCacheDir, entry.relFile);
    try {
      if (!this.nb.fs.existsSync(full)) return null;
      const parsed = JSON.parse(stripBom(this.nb.fs.readFileSync(full, "utf8"))) as {
        peaks?: number[];
        duration?: number;
      };
      if (Array.isArray(parsed.peaks) && parsed.peaks.length > 0) {
        entry.atime = Date.now();
        this.rememberPeaks(hash, parsed.peaks);
        item.peaks = parsed.peaks;
        if (typeof parsed.duration === "number") item.duration = parsed.duration;
        return parsed.peaks;
      }
    } catch {
      // regenerate cleanly
    }
    return null;
  }

  private rememberPeaks(hash: string, peaks: number[]): void {
    if (this.peaksMemory.size >= 400) {
      const oldest = this.peaksMemory.keys().next().value;
      if (oldest) this.peaksMemory.delete(oldest);
    }
    this.peaksMemory.set(hash, peaks);
  }

  storePeaksForItem(item: AssetItem, peaks: number[], duration: number): void {
    const hash = makeMediaCacheKey(item);
    item.peaks = peaks;
    if (isFinite(duration) && duration > 0) item.duration = duration;
    this.rememberPeaks(hash, peaks);

    if (!this.nb || !this.paths) return;
    try {
      ensureDirSync(this.nb, this.paths.waveformsDir);
      const relFile = this.nb.path.join("waveforms", hash + ".json");
      const full = this.nb.path.join(this.paths.mediaCacheDir, relFile);
      const body = JSON.stringify({ peaks, duration: Math.round(duration * 1000) / 1000 });
      this.nb.fs.promises.writeFile(full, body, "utf8").catch(() => {});
      this.meta.set(hash, {
        key: hash,
        kind: "waveform",
        relFile,
        bytes: Buffer.byteLength(body, "utf8"),
        atime: Date.now(),
        duration
      });
      this.scheduleSaveMeta();
    } catch {
      // non-fatal
    }
  }

  enqueueVisible(items: AssetItem[]): void {
    if (!this.enabled) return;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (!this.needsGeneration(it)) continue;
      const hash = makeMediaCacheKey(it);
      if (this.failedHashes.has(hash)) continue;
      if (this.queuedHashes.has(hash)) {
        const idx = this.queue.findIndex((q) => makeMediaCacheKey(q) === hash);
        if (idx > 0) {
          this.queue.splice(idx, 1);
          this.queue.unshift(it);
        }
        continue;
      }
      this.queuedHashes.add(hash);
      this.queue.unshift(it);
    }
    if (this.queue.length > MAX_QUEUE_LENGTH) {
      const dropped = this.queue.splice(MAX_QUEUE_LENGTH);
      for (const d of dropped) this.queuedHashes.delete(makeMediaCacheKey(d));
    }
    this.pump();
  }

  private needsGeneration(item: AssetItem): boolean {
    if (!isEligibleForBackgroundCache(item)) return false;
    const hash = makeMediaCacheKey(item);
    if (this.failedHashes.has(hash)) return false;

    if (item.kind === "audio") {
      if (this.getPeaksSync(item)) return false;
      return true;
    }

    if (item.kind === "video") {
      const entry = this.meta.get(hash);
      if (entry && entry.kind === "thumb" && this.nb && this.paths) {
        const full = this.nb.path.join(this.paths.mediaCacheDir, entry.relFile);
        if (this.nb.fs.existsSync(full)) {
          item.cachedThumb = full;
          return false;
        }
      }
      return true;
    }

    return false;
  }

  private recycleDecodeContext(): void {
    if (this.decodeIdleTimer) {
      clearTimeout(this.decodeIdleTimer);
      this.decodeIdleTimer = 0;
    }
    if (this.decodeCtx) {
      const old = this.decodeCtx;
      this.decodeCtx = null;
      this.decodeOpsSinceRecycle = 0;
      old.close().catch(() => {});
    }
  }

  private scheduleDecodeIdleClose(): void {
    if (this.decodeIdleTimer) clearTimeout(this.decodeIdleTimer);
    this.decodeIdleTimer = window.setTimeout(() => {
      this.decodeIdleTimer = 0;
      this.recycleDecodeContext();
    }, 4000);
  }

  private pump(): void {
    if (this.running || this.paused || !this.enabled || this.queue.length === 0) return;
    this.running = true;

    const item = this.queue.shift()!;
    const hash = makeMediaCacheKey(item);
    this.queuedHashes.delete(hash);

    const cooldown = item.kind === "video" ? VIDEO_JOB_COOLDOWN_MS : AUDIO_JOB_COOLDOWN_MS;
    const scheduleNext = () => {
      this.running = false;
      if (!this.paused && this.enabled && this.queue.length > 0) {
        window.setTimeout(() => this.pump(), cooldown);
      } else {
        this.scheduleDecodeIdleClose();
      }
    };

    if (!this.needsGeneration(item)) {
      this.running = false;
      if (this.queue.length > 0 && !this.paused) {
        window.setTimeout(() => this.pump(), 16);
      }
      return;
    }

    const work =
      item.kind === "audio"
        ? this.generateAudioWaveform(item, hash)
        : this.generateVideoThumbnail(item, hash);

    work
      .then((updated) => {
        if (updated && this.onItemUpdated) {
          this.onItemUpdated(item);
        }
        this.enforceSizeCap();
      })
      .catch(() => {
        this.failedHashes.add(hash);
      })
      .finally(scheduleNext);
  }

  private async generateAudioWaveform(item: AssetItem, hash: string): Promise<boolean> {
    if (!this.nb || !this.paths) return false;
    try {
      const raw = await this.nb.fs.promises.readFile(item.path);
      const arrBuf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);

      if (!this.decodeCtx || this.decodeOpsSinceRecycle >= DECODE_CTX_RECYCLE_COUNT) {
        this.recycleDecodeContext();
        const AC =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.decodeCtx = new AC();
      }

      const decoded = await this.decodeCtx.decodeAudioData(arrBuf);
      this.decodeOpsSinceRecycle++;
      const peaks = extractPeaksFromAudioBuffer(decoded, DEFAULT_WAVEFORM_BINS);
      this.storePeaksForItem(item, peaks, decoded.duration);

      if (this.decodeOpsSinceRecycle >= DECODE_CTX_RECYCLE_COUNT) {
        this.recycleDecodeContext();
      }
      return true;
    } catch {
      this.failedHashes.add(hash);
      return false;
    }
  }

  private async generateVideoThumbnail(item: AssetItem, hash: string): Promise<boolean> {
    if (!this.nb || !this.paths) return false;

    if (PLAYABLE_VIDEO_EXT.has(item.ext)) {
      const okHtml5 = await this.extractThumbViaHtml5Video(item, hash);
      if (okHtml5) return true;
    }

    if (await this.hasFfmpegAsync()) {
      return this.extractThumbViaFfmpeg(item, hash);
    }

    this.failedHashes.add(hash);
    return false;
  }

  private getSharedCanvas(width: number, height: number): HTMLCanvasElement {
    if (!this.sharedThumbCanvas) {
      this.sharedThumbCanvas = document.createElement("canvas");
    }
    if (this.sharedThumbCanvas.width !== width) this.sharedThumbCanvas.width = width;
    if (this.sharedThumbCanvas.height !== height) this.sharedThumbCanvas.height = height;
    return this.sharedThumbCanvas;
  }

  private extractThumbViaHtml5Video(item: AssetItem, hash: string): Promise<boolean> {
    const nb = this.nb;
    const paths = this.paths;
    if (!nb || !paths) return Promise.resolve(false);

    return new Promise((resolve) => {
      const video = document.createElement("video");
      video.muted = true;
      video.preload = "metadata";
      video.playsInline = true;

      let settled = false;
      const cleanup = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        try {
          video.onloadedmetadata = null;
          video.onseeked = null;
          video.onerror = null;
          video.pause();
          video.removeAttribute("src");
          video.load();
        } catch {
          // ignore
        }
        resolve(result);
      };

      const timeoutId = window.setTimeout(() => cleanup(false), 4500);

      video.onerror = () => cleanup(false);

      video.onloadedmetadata = () => {
        const dur = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const target = dur > 0.4 ? Math.min(dur * 0.18, 1.5) : 0;
        try {
          video.currentTime = target;
        } catch {
          cleanup(false);
        }
      };

      video.onseeked = () => {
        try {
          const vw = video.videoWidth || 320;
          const vh = video.videoHeight || 180;
          const outW = 320;
          const outH = Math.max(90, Math.min(320, Math.round((vh / vw) * outW)));
          const canvas = this.getSharedCanvas(outW, outH);
          const ctx = canvas.getContext("2d");
          if (!ctx) return cleanup(false);
          ctx.clearRect(0, 0, outW, outH);
          ctx.drawImage(video, 0, 0, outW, outH);

          let dataUrl = canvas.toDataURL("image/webp", 0.76);
          let ext = ".webp";
          if (!dataUrl.startsWith("data:image/webp")) {
            dataUrl = canvas.toDataURL("image/jpeg", 0.78);
            ext = ".jpg";
          }
          const b64 = dataUrl.split(",")[1];
          if (!b64) return cleanup(false);
          const buf = Buffer.from(b64, "base64");

          ensureDirSync(nb, paths.thumbsDir);
          const relFile = nb.path.join("thumbs", hash + ext);
          const full = nb.path.join(paths.mediaCacheDir, relFile);
          nb.fs.promises
            .writeFile(full, buf)
            .then(() => {
              item.cachedThumb = full;
              if (isFinite(video.duration) && video.duration > 0) item.duration = video.duration;
              item.width = vw;
              item.height = vh;

              this.meta.set(hash, {
                key: hash,
                kind: "thumb",
                relFile,
                bytes: buf.length,
                atime: Date.now(),
                duration: item.duration,
                width: vw,
                height: vh
              });
              this.scheduleSaveMeta();
              cleanup(true);
            })
            .catch(() => cleanup(false));
        } catch {
          cleanup(false);
        }
      };

      video.src = toFileUrl(item.path);
    });
  }

  private hasFfmpegAsync(): Promise<boolean> {
    if (this.ffmpegProbePromise) return this.ffmpegProbePromise;
    if (!this.nb) {
      this.ffmpegProbePromise = Promise.resolve(false);
      return this.ffmpegProbePromise;
    }
    const nb = this.nb;
    this.ffmpegProbePromise = new Promise((resolve) => {
      try {
        nb.cp.execFile("ffmpeg", ["-version"], { timeout: 2000 }, (err) => {
          resolve(!err);
        });
      } catch {
        resolve(false);
      }
    });
    return this.ffmpegProbePromise;
  }

  private extractThumbViaFfmpeg(item: AssetItem, hash: string): Promise<boolean> {
    const nb = this.nb;
    const paths = this.paths;
    if (!nb || !paths) return Promise.resolve(false);

    ensureDirSync(nb, paths.thumbsDir);
    const relFile = nb.path.join("thumbs", hash + ".jpg");
    const full = nb.path.join(paths.mediaCacheDir, relFile);

    return new Promise((resolve) => {
      const args = [
        "-v",
        "error",
        "-threads",
        "1",
        "-ss",
        "0.5",
        "-i",
        item.path,
        "-frames:v",
        "1",
        "-vf",
        "scale=320:-2",
        "-q:v",
        "5",
        "-y",
        full
      ];
      nb.cp.execFile("ffmpeg", args, { timeout: 6000 }, (err) => {
        if (err || !nb.fs.existsSync(full)) {
          this.failedHashes.add(hash);
          return resolve(false);
        }
        try {
          const st = nb.fs.statSync(full);
          if (st.size === 0) {
            nb.fs.unlinkSync(full);
            return resolve(false);
          }
          item.cachedThumb = full;
          this.meta.set(hash, {
            key: hash,
            kind: "thumb",
            relFile,
            bytes: st.size,
            atime: Date.now()
          });
          this.scheduleSaveMeta();
          resolve(true);
        } catch {
          resolve(false);
        }
      });
    });
  }

  enforceSizeCap(): void {
    if (!this.nb || !this.paths) return;
    const maxBytes = this.maxCacheMB * 1024 * 1024;
    const toEvict = planLruEviction(Array.from(this.meta.values()), maxBytes);
    if (toEvict.length === 0) return;

    for (let i = 0; i < toEvict.length; i++) {
      const entry = toEvict[i]!;
      const full = this.nb.path.join(this.paths.mediaCacheDir, entry.relFile);
      try {
        if (this.nb.fs.existsSync(full)) this.nb.fs.unlinkSync(full);
      } catch {
        // ignore
      }
      this.meta.delete(entry.key);
      this.peaksMemory.delete(entry.key);
    }
    this.scheduleSaveMeta();
  }

  getStats(): CacheStats {
    if (!this.nb || !this.paths) {
      return {
        totalBytes: 0,
        thumbBytes: 0,
        waveformBytes: 0,
        renderBytes: 0,
        thumbCount: 0,
        waveformCount: 0,
        renderCount: 0
      };
    }
    const thumbs = getDirStats(this.nb, this.paths.thumbsDir);
    const waves = getDirStats(this.nb, this.paths.waveformsDir);
    const renders = getDirStats(this.nb, this.paths.rendersDir);
    return {
      totalBytes: thumbs.bytes + waves.bytes + renders.bytes,
      thumbBytes: thumbs.bytes,
      waveformBytes: waves.bytes,
      renderBytes: renders.bytes,
      thumbCount: thumbs.count,
      waveformCount: waves.count,
      renderCount: renders.count
    };
  }

  clearAllCaches(): void {
    this.queue = [];
    this.queuedHashes.clear();
    this.meta.clear();
    this.peaksMemory.clear();
    this.failedHashes.clear();
    this.recycleDecodeContext();
    if (!this.nb || !this.paths) return;
    clearDirectoryFiles(this.nb, this.paths.thumbsDir);
    clearDirectoryFiles(this.nb, this.paths.waveformsDir);
    clearDirectoryFiles(this.nb, this.paths.rendersDir);
    const mp = this.getMetaPath();
    try {
      if (mp && this.nb.fs.existsSync(mp)) this.nb.fs.unlinkSync(mp);
    } catch {
      // ignore
    }
  }
}
