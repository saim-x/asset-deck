import type { AssetItem, CacheStats } from "../types";
import type { StoragePaths } from "../state/config";
import { ensureDirSync, getNodeBridge, hashString, toFileUrl, type NodeBridge } from "./platform";
import { NATIVE_BROWSER_AUDIO_EXT, PLAYABLE_VIDEO_EXT } from "./scanner";
import {
  DEFAULT_WAVEFORM_BINS,
  extractPeaksFromAudioBuffer,
  extractPeaksFromChannelData
} from "./waveform";
import { UNCOMPRESSED_AUDIO_EXT } from "./audioEngine";

export const MAX_BG_COMPRESSED_AUDIO_BYTES = 4 * 1024 * 1024;    // 4 MB MP3/OGG/M4A (~3-4 min max)
export const MAX_BG_UNCOMPRESSED_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MB WAV/AIFF (~1.1 min max)
export const MAX_BG_IMAGE_BYTES = 100 * 1024 * 1024;             // 100 MB max for exotic image (.psd/.exr/.tif)
const MAX_QUEUE_LENGTH = 40;
const AUDIO_JOB_COOLDOWN_MS = 180;
const VIDEO_JOB_COOLDOWN_MS = 260;
const DECODE_CTX_RECYCLE_COUNT = 12;
const FFMPEG_SPRITE_FRAMES = 8;

export interface CacheMetaEntry {
  key: string;
  kind: "thumb" | "waveform" | "proxy";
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
 * - Audio: caps compressed/uncompressed sizes to prevent multi-GB PCM OOM spikes on huge tracks
 *   and skips files that already have a _Mister Horse Previews PNG.
 * - Video: allows ALL sizes (including multi-GB / multi-hour B-roll) because both HTML5
 *   preload="metadata" and ffmpeg fast-input-seek (-ss before -i) read only headers + keyframes.
 * - Image: allows non-native formats (.psd/.tga/.tif/.heic/.exr) that need a cached browser thumb.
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
    return true;
  }

  if (item.kind === "image") {
    if (item.poster || item.cachedThumb) return false;
    return item.size <= MAX_BG_IMAGE_BYTES;
  }

  return false;
}

/**
 * Pure LRU eviction planner: given cache entries and a byte cap, returns entries to evict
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

interface BinaryPaths {
  ffmpeg: string | null;
  ffprobe: string | null;
}

export class MediaCacheManager {
  private paths: StoragePaths | null;
  private nb: NodeBridge | null;
  private meta = new Map<string, CacheMetaEntry>();
  private peaksMemory = new Map<string, number[]>();
  private failedHashes = new Set<string>();
  private queue: AssetItem[] = [];
  private queuedHashes = new Set<string>();
  private inflightProxies = new Map<string, Promise<string | null>>();
  private running = false;
  private paused = false;
  private enabled = true;
  private maxCacheMB = 500;
  private saveMetaTimer = 0;
  private binProbePromise: Promise<BinaryPaths> | null = null;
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
      this.flushMetaAsync();
    }, 1200);
  }

  private flushMetaAsync(): void {
    const mp = this.getMetaPath();
    if (!this.nb || !this.paths || !mp) return;
    try {
      ensureDirSync(this.nb, this.paths.mediaCacheDir);
      const arr = Array.from(this.meta.values());
      this.nb.fs.promises.writeFile(mp, JSON.stringify(arr), "utf8").catch(() => {});
    } catch {
      // non-fatal
    }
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

  /**
   * Viewport-only dynamic loading: replaces stale scrolled-past queue items with ONLY
   * the currently visible cards so jumping across 100,000+ assets never builds a backlog.
   */
  enqueueVisible(items: AssetItem[]): void {
    if (!this.enabled) return;
    const nextQueue: AssetItem[] = [];
    const nextHashes = new Set<string>();

    for (let i = 0; i < items.length && nextQueue.length < MAX_QUEUE_LENGTH; i++) {
      const it = items[i]!;
      if (!this.needsGeneration(it)) continue;
      const hash = makeMediaCacheKey(it);
      if (this.failedHashes.has(hash) || nextHashes.has(hash)) continue;
      nextHashes.add(hash);
      nextQueue.push(it);
    }

    this.queue = nextQueue;
    this.queuedHashes = nextHashes;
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

    if (item.kind === "video" || item.kind === "image") {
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

    const cooldown = item.kind === "audio" ? AUDIO_JOB_COOLDOWN_MS : VIDEO_JOB_COOLDOWN_MS;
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
        : item.kind === "video"
          ? this.generateVideoThumbnail(item, hash)
          : this.generateExoticImageThumbnail(item, hash);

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

    // 1. Try native Web Audio decode first for browser-supported formats
    if (NATIVE_BROWSER_AUDIO_EXT.has(item.ext)) {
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
        // Fall through to ffmpeg for unusual codecs/containers (e.g., ADPCM WAV, 24-bit AIFF)
      }
    }

    // 2. Exotic audio fallback (.wma, .aiff, .ac3, .amr, .caf, .wv, .ape) via ffmpeg streaming low-rate PCM
    const bins = await this.resolveBinaries();
    if (bins.ffmpeg) {
      const ok = await this.extractAudioPeaksViaFfmpeg(item, bins);
      if (ok) return true;
    }

    this.failedHashes.add(hash);
    return false;
  }

  private extractAudioPeaksViaFfmpeg(item: AssetItem, bins: BinaryPaths): Promise<boolean> {
    const nb = this.nb;
    if (!nb || !bins.ffmpeg) return Promise.resolve(false);

    return new Promise((resolve) => {
      // Stream 400 Hz mono 16-bit PCM (max 5 min -> ~240 KB total RAM!) directly from ffmpeg stdout
      const args = [
        "-v",
        "error",
        "-threads",
        "1",
        "-t",
        "300",
        "-i",
        item.path,
        "-ac",
        "1",
        "-ar",
        "400",
        "-f",
        "s16le",
        "pipe:1"
      ];
      nb.cp.execFile(
        bins.ffmpeg!,
        args,
        { timeout: 6000, encoding: "buffer", maxBuffer: 2 * 1024 * 1024 } as unknown as { timeout: number },
        async (err, stdout) => {
          const buf = stdout as unknown as Buffer;
          if (err || !buf || buf.length < 32) {
            return resolve(false);
          }
          const sampleCount = Math.floor(buf.length / 2);
          const samples = new Float32Array(sampleCount);
          for (let i = 0; i < sampleCount; i++) {
            samples[i] = buf.readInt16LE(i * 2) / 32768;
          }
          const peaks = extractPeaksFromChannelData(samples, DEFAULT_WAVEFORM_BINS);
          let dur = sampleCount / 400;
          if (bins.ffprobe) {
            const probed = await this.probeMediaMetadata(item.path, bins.ffprobe);
            if (probed.duration && probed.duration > 0) dur = probed.duration;
          }
          this.storePeaksForItem(item, peaks, dur);
          resolve(true);
        }
      );
    });
  }

  private async generateVideoThumbnail(item: AssetItem, hash: string): Promise<boolean> {
    if (!this.nb || !this.paths) return false;

    // 1. Browser-playable video (.mp4/.webm/.m4v/H.264 .mov/.mkv): fast header-only HTML5 frame grab
    if (PLAYABLE_VIDEO_EXT.has(item.ext)) {
      const okHtml5 = await this.extractThumbViaHtml5Video(item, hash);
      if (okHtml5) return true;
    }

    // 2. Non-HTML5 video (.wmv/.avi/.flv/.mxf/.mts/.mpg/ProRes .mov) or HTML5 fallback:
    //    Generate a multi-frame vertical scrub sprite sheet via ffmpeg so hover scrubbing works at 120fps!
    const bins = await this.resolveBinaries();
    if (bins.ffmpeg) {
      const okFfmpeg = await this.extractVideoThumbOrSpriteViaFfmpeg(item, hash, bins);
      if (okFfmpeg) return true;
    }

    // 3. Zero-install OS native fallback (Windows Shell IShellItemImageFactory / macOS QuickLook)
    const okOs = await this.extractThumbViaOsFallback(item, hash);
    if (okOs) return true;

    this.failedHashes.add(hash);
    return false;
  }

  private async generateExoticImageThumbnail(item: AssetItem, hash: string): Promise<boolean> {
    if (!this.nb || !this.paths) return false;

    const bins = await this.resolveBinaries();
    if (bins.ffmpeg) {
      const okFfmpeg = await this.extractSingleFrameViaFfmpeg(item, hash, bins.ffmpeg, false);
      if (okFfmpeg) return true;
    }

    const okOs = await this.extractThumbViaOsFallback(item, hash);
    if (okOs) return true;

    this.failedHashes.add(hash);
    return false;
  }

  /**
   * On-demand lightweight H.264 .mp4 hover proxy for non-HTML5 video formats (.wmv, .avi, .flv,
   * .mxf, .mts, ProRes .mov) when hovering in Loop mode or with hover audio enabled.
   * Stored in cache/proxies/ under the LRU cap.
   */
  getOrCreateVideoProxy(item: AssetItem): Promise<string | null> {
    const nb = this.nb;
    const paths = this.paths;
    if (!nb || !paths || item.kind !== "video") return Promise.resolve(null);

    const hash = makeMediaCacheKey(item);
    const proxyKey = "vproxy:" + hash;
    const existing = this.meta.get(proxyKey);
    if (existing) {
      const full = nb.path.join(paths.mediaCacheDir, existing.relFile);
      if (nb.fs.existsSync(full)) {
        existing.atime = Date.now();
        return Promise.resolve(full);
      }
    }

    const pending = this.inflightProxies.get(proxyKey);
    if (pending) return pending;

    const job = (async (): Promise<string | null> => {
      const bins = await this.resolveBinaries();
      if (!bins.ffmpeg) return null;

      ensureDirSync(nb, paths.proxiesDir);
      const relFile = nb.path.join("proxies", hash + ".mp4");
      const full = nb.path.join(paths.mediaCacheDir, relFile);

      const ok = await new Promise<boolean>((resolve) => {
        const args = [
          "-v",
          "error",
          "-threads",
          "1",
          "-t",
          "12",
          "-i",
          item.path,
          "-vf",
          "scale='min(480,iw)':-2",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-crf",
          "28",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-b:a",
          "96k",
          "-movflags",
          "+faststart",
          "-y",
          full
        ];
        nb.cp.execFile(bins.ffmpeg!, args, { timeout: 10000 }, (err) => {
          resolve(!err && nb.fs.existsSync(full));
        });
      });

      if (!ok) {
        try {
          if (nb.fs.existsSync(full)) nb.fs.unlinkSync(full);
        } catch {
          // ignore
        }
        return null;
      }

      try {
        const st = nb.fs.statSync(full);
        if (st.size === 0) {
          nb.fs.unlinkSync(full);
          return null;
        }
        this.meta.set(proxyKey, {
          key: proxyKey,
          kind: "proxy",
          relFile,
          bytes: st.size,
          atime: Date.now()
        });
        this.scheduleSaveMeta();
        this.enforceSizeCap();
        return full;
      } catch {
        return null;
      }
    })().finally(() => {
      this.inflightProxies.delete(proxyKey);
    });

    this.inflightProxies.set(proxyKey, job);
    return job;
  }

  /**
   * On-demand lightweight WAV preview proxy for exotic audio formats Chromium cannot decode
   * natively (.wma, .ac3, .amr, .caf, 24-bit .aiff, .wv, .ape).
   */
  getOrCreateAudioProxy(item: AssetItem): Promise<string | null> {
    const nb = this.nb;
    const paths = this.paths;
    if (!nb || !paths || item.kind !== "audio") return Promise.resolve(null);

    const hash = makeMediaCacheKey(item);
    const proxyKey = "aproxy:" + hash;
    const existing = this.meta.get(proxyKey);
    if (existing) {
      const full = nb.path.join(paths.mediaCacheDir, existing.relFile);
      if (nb.fs.existsSync(full)) {
        existing.atime = Date.now();
        return Promise.resolve(full);
      }
    }

    const pending = this.inflightProxies.get(proxyKey);
    if (pending) return pending;

    const job = (async (): Promise<string | null> => {
      const bins = await this.resolveBinaries();
      if (!bins.ffmpeg) return null;

      ensureDirSync(nb, paths.proxiesDir);
      const relFile = nb.path.join("proxies", hash + ".mp3");
      const full = nb.path.join(paths.mediaCacheDir, relFile);

      const ok = await new Promise<boolean>((resolve) => {
        const args = [
          "-v",
          "error",
          "-threads",
          "1",
          "-t",
          "180",
          "-i",
          item.path,
          "-c:a",
          "libmp3lame",
          "-b:a",
          "160k",
          "-y",
          full
        ];
        nb.cp.execFile(bins.ffmpeg!, args, { timeout: 9000 }, (err) => {
          resolve(!err && nb.fs.existsSync(full));
        });
      });

      if (!ok) {
        try {
          if (nb.fs.existsSync(full)) nb.fs.unlinkSync(full);
        } catch {
          // ignore
        }
        return null;
      }

      try {
        const st = nb.fs.statSync(full);
        if (st.size === 0) {
          nb.fs.unlinkSync(full);
          return null;
        }
        this.meta.set(proxyKey, {
          key: proxyKey,
          kind: "proxy",
          relFile,
          bytes: st.size,
          atime: Date.now()
        });
        this.scheduleSaveMeta();
        this.enforceSizeCap();
        return full;
      } catch {
        return null;
      }
    })().finally(() => {
      this.inflightProxies.delete(proxyKey);
    });

    this.inflightProxies.set(proxyKey, job);
    return job;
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
        // Fast near-start seek works cleanly even on multi-hour 4K videos
        const target = dur > 0.4 ? Math.min(dur * 0.15, 2.0) : 0;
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

  private resolveBinaries(): Promise<BinaryPaths> {
    if (this.binProbePromise) return this.binProbePromise;
    if (!this.nb) {
      this.binProbePromise = Promise.resolve({ ffmpeg: null, ffprobe: null });
      return this.binProbePromise;
    }
    const nb = this.nb;

    const findBin = (name: string): Promise<string | null> => {
      const candidates: string[] = [name];
      if (nb.platform === "darwin") {
        candidates.push(`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`);
      } else if (nb.platform === "linux") {
        candidates.push(`/usr/bin/${name}`, `/usr/local/bin/${name}`);
      }

      return new Promise((resolve) => {
        const tryNext = (idx: number) => {
          if (idx >= candidates.length) return resolve(null);
          const bin = candidates[idx]!;
          try {
            nb.cp.execFile(bin, ["-version"], { timeout: 2000 }, (err) => {
              if (!err) resolve(bin);
              else tryNext(idx + 1);
            });
          } catch {
            tryNext(idx + 1);
          }
        };
        tryNext(0);
      });
    };

    this.binProbePromise = Promise.all([findBin("ffmpeg"), findBin("ffprobe")]).then(
      ([ffmpeg, ffprobe]) => ({ ffmpeg, ffprobe })
    );
    return this.binProbePromise;
  }

  private probeMediaMetadata(
    filePath: string,
    ffprobeBin: string
  ): Promise<{ duration?: number; width?: number; height?: number }> {
    const nb = this.nb;
    if (!nb) return Promise.resolve({});
    return new Promise((resolve) => {
      const args = [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "format=duration:stream=width,height",
        "-of",
        "json",
        filePath
      ];
      nb.cp.execFile(ffprobeBin, args, { timeout: 3500 }, (err, stdout) => {
        if (err || !stdout) return resolve({});
        try {
          const parsed = JSON.parse(String(stdout)) as {
            format?: { duration?: string };
            streams?: Array<{ width?: number; height?: number }>;
          };
          const dur = parsed.format?.duration ? parseFloat(parsed.format.duration) : NaN;
          const st = parsed.streams && parsed.streams[0];
          resolve({
            duration: isFinite(dur) && dur > 0 ? dur : undefined,
            width: st && typeof st.width === "number" && st.width > 0 ? st.width : undefined,
            height: st && typeof st.height === "number" && st.height > 0 ? st.height : undefined
          });
        } catch {
          resolve({});
        }
      });
    });
  }

  /**
   * Generates a lightweight 8-frame vertical scrub sprite sheet (320x1440) for non-HTML5
   * video formats (.wmv, .avi, .flv, .mxf, .mts, ProRes .mov) using fast keyframe input seeks,
   * falling back cleanly to a single-frame poster when duration is very short or unavailable.
   */
  private async extractVideoThumbOrSpriteViaFfmpeg(
    item: AssetItem,
    hash: string,
    bins: BinaryPaths
  ): Promise<boolean> {
    const nb = this.nb;
    const paths = this.paths;
    if (!nb || !paths || !bins.ffmpeg) return false;

    const probed = bins.ffprobe ? await this.probeMediaMetadata(item.path, bins.ffprobe) : {};
    if (probed.duration) item.duration = probed.duration;
    if (probed.width) item.width = probed.width;
    if (probed.height) item.height = probed.height;

    // For clips >= 1.2s, build a fast 8-frame vertical scrub sprite sheet (320x1440)
    // using independent fast input seeks (-ss BEFORE -i -> reads keyframes only, even on 10 GB clips)
    if (probed.duration && probed.duration >= 1.2) {
      ensureDirSync(nb, paths.thumbsDir);
      const relFile = nb.path.join("thumbs", hash + ".jpg");
      const full = nb.path.join(paths.mediaCacheDir, relFile);

      const dur = probed.duration;
      const args: string[] = ["-v", "error", "-threads", "1"];
      const filterParts: string[] = [];

      for (let i = 0; i < FFMPEG_SPRITE_FRAMES; i++) {
        const frac = (i + 0.5) / FFMPEG_SPRITE_FRAMES;
        const ts = Math.max(0, Math.min(dur - 0.1, dur * frac));
        args.push("-noaccurate_seek", "-ss", ts.toFixed(2), "-i", item.path);
        filterParts.push(
          `[${i}:v]scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2:color=#0c0c0e,setsar=1[f${i}]`
        );
      }

      const vstackInputs = Array.from({ length: FFMPEG_SPRITE_FRAMES }, (_, i) => `[f${i}]`).join("");
      const filterGraph = `${filterParts.join(";")};${vstackInputs}vstack=inputs=${FFMPEG_SPRITE_FRAMES}[out]`;

      args.push(
        "-filter_complex",
        filterGraph,
        "-map",
        "[out]",
        "-frames:v",
        "1",
        "-q:v",
        "6",
        "-y",
        full
      );

      const spriteOk = await new Promise<boolean>((resolve) => {
        nb.cp.execFile(bins.ffmpeg!, args, { timeout: 9000 }, (err) => {
          if (err || !nb.fs.existsSync(full)) return resolve(false);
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
              atime: Date.now(),
              duration: item.duration,
              width: item.width,
              height: item.height
            });
            this.scheduleSaveMeta();
            resolve(true);
          } catch {
            resolve(false);
          }
        });
      });

      if (spriteOk) return true;
    }

    return this.extractSingleFrameViaFfmpeg(item, hash, bins.ffmpeg, true);
  }

  private extractSingleFrameViaFfmpeg(
    item: AssetItem,
    hash: string,
    ffmpegBin: string,
    seekForVideo: boolean
  ): Promise<boolean> {
    const nb = this.nb;
    const paths = this.paths;
    if (!nb || !paths) return Promise.resolve(false);

    ensureDirSync(nb, paths.thumbsDir);
    const relFile = nb.path.join("thumbs", hash + ".jpg");
    const full = nb.path.join(paths.mediaCacheDir, relFile);

    return new Promise((resolve) => {
      const args = ["-v", "error", "-threads", "1"];
      if (seekForVideo) {
        const seekSec = item.duration && item.duration > 0.4 ? Math.min(item.duration * 0.15, 1.5) : 0.25;
        args.push("-noaccurate_seek", "-ss", seekSec.toFixed(2));
      }
      args.push("-i", item.path, "-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "5", "-y", full);

      nb.cp.execFile(ffmpegBin, args, { timeout: 6500 }, (err) => {
        if (err || !nb.fs.existsSync(full)) {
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
            atime: Date.now(),
            duration: item.duration,
            width: item.width,
            height: item.height
          });
          this.scheduleSaveMeta();
          resolve(true);
        } catch {
          resolve(false);
        }
      });
    });
  }

  /**
   * Zero-install OS native thumbnail fallback when ffmpeg is not available:
   * - Windows: Shell IShellItemImageFactory (.wmv, .avi, .mov, .heic, .tif, etc.)
   * - macOS: QuickLook qlmanage -t (.mov ProRes, .heic, .psd, .ai, .tif, etc.)
   */
  private extractThumbViaOsFallback(item: AssetItem, hash: string): Promise<boolean> {
    const nb = this.nb;
    const paths = this.paths;
    if (!nb || !paths) return Promise.resolve(false);

    ensureDirSync(nb, paths.thumbsDir);

    if (nb.platform === "win32") {
      const relFile = nb.path.join("thumbs", hash + ".jpg");
      const full = nb.path.join(paths.mediaCacheDir, relFile);
      const srcEsc = item.path.replace(/'/g, "''");
      const dstEsc = full.replace(/'/g, "''");

      const ps = [
        "$ErrorActionPreference='Stop'",
        "Add-Type -AssemblyName System.Drawing",
        "Add-Type @'",
        "using System; using System.Drawing; using System.Runtime.InteropServices;",
        "public class AdThumb {",
        "  [ComImport, Guid(\"bcc18b79-ba16-442f-80c4-8a59c30c463b\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
        "  interface IShellItemImageFactory { void GetImage([In, MarshalAs(UnmanagedType.Struct)] SIZE size, int flags, out IntPtr phbm); }",
        "  [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx; public int cy; }",
        "  [DllImport(\"shell32.dll\", CharSet=CharSet.Unicode)] static extern int SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItemImageFactory ppv);",
        "  [DllImport(\"gdi32.dll\")] static extern bool DeleteObject(IntPtr h);",
        "  public static void Save(string src, string dst) {",
        "    Guid g = new Guid(\"bcc18b79-ba16-442f-80c4-8a59c30c463b\"); IShellItemImageFactory f;",
        "    if (SHCreateItemFromParsingName(src, IntPtr.Zero, ref g, out f) != 0) return;",
        "    IntPtr hbm; SIZE s = new SIZE { cx = 320, cy = 320 };",
        "    f.GetImage(s, 0x00000004, out hbm); if (hbm == IntPtr.Zero) return;",
        "    try { using (var bmp = Image.FromHbitmap(hbm)) { bmp.Save(dst, System.Drawing.Imaging.ImageFormat.Jpeg); } } finally { DeleteObject(hbm); }",
        "  }",
        "}",
        "'@",
        `[AdThumb]::Save('${srcEsc}','${dstEsc}')`
      ].join("\n");

      const encoded = Buffer.from(ps, "utf16le").toString("base64");
      return new Promise((resolve) => {
        nb.cp.execFile(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
          { timeout: 6000 },
          (err) => {
            if (err || !nb.fs.existsSync(full)) return resolve(false);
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
          }
        );
      });
    }

    if (nb.platform === "darwin") {
      const relFile = nb.path.join("thumbs", hash + ".png");
      const full = nb.path.join(paths.mediaCacheDir, relFile);
      const expectedQl = nb.path.join(paths.thumbsDir, nb.path.basename(item.path) + ".png");
      return new Promise((resolve) => {
        nb.cp.execFile("qlmanage", ["-t", "-s", "320", "-o", paths.thumbsDir, item.path], { timeout: 6000 }, (err) => {
          if (err || !nb.fs.existsSync(expectedQl)) return resolve(false);
          try {
            nb.fs.renameSync(expectedQl, full);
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

    return Promise.resolve(false);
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
    const proxies = getDirStats(this.nb, this.paths.proxiesDir);
    const renders = getDirStats(this.nb, this.paths.rendersDir);
    return {
      totalBytes: thumbs.bytes + waves.bytes + proxies.bytes + renders.bytes,
      thumbBytes: thumbs.bytes + proxies.bytes,
      waveformBytes: waves.bytes,
      renderBytes: renders.bytes,
      thumbCount: thumbs.count + proxies.count,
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
    clearDirectoryFiles(this.nb, this.paths.proxiesDir);
    clearDirectoryFiles(this.nb, this.paths.rendersDir);
    const mp = this.getMetaPath();
    try {
      if (mp && this.nb.fs.existsSync(mp)) this.nb.fs.unlinkSync(mp);
    } catch {
      // ignore
    }
  }
}
