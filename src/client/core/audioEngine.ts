import type { AssetItem, TrimRange } from "../types";
import type { StoragePaths } from "../state/config";
import { ensureDirSync, getNodeBridge, hashString, toFileUrl } from "./platform";
import { NATIVE_BROWSER_AUDIO_EXT } from "./scanner";
import { DEFAULT_WAVEFORM_BINS, extractPeaksFromAudioBuffer } from "./waveform";

const MAX_BUFFER_CACHE_COUNT = 12;
const MAX_BUFFER_CACHE_BYTES = 48 * 1024 * 1024; // Hard 48 MB RAM cap for decoded PCM
const IDLE_PURGE_MS = 60_000;
const RAMP_SEC = 0.005; // 5ms anti-click envelope

export const UNCOMPRESSED_AUDIO_EXT = new Set([".wav", ".aif", ".aiff"]);
export const MAX_WEBAUDIO_COMPRESSED_BYTES = 6 * 1024 * 1024;   // ~5 min MP3 -> <= 55 MB PCM
export const MAX_WEBAUDIO_UNCOMPRESSED_BYTES = 24 * 1024 * 1024; // ~2.2 min WAV -> <= 48 MB PCM

/**
 * Decides whether an audio asset is safe to fully decode into RAM via Web Audio's
 * decodeAudioData(). Larger files (e.g. 40 MB–1 GB extended/10-hour MP3s) stream
 * cleanly via HTML5 <audio> with <5 MB RAM instead of causing multi-GB PCM spikes.
 */
export function shouldUseWebAudioDecode(item: Pick<AssetItem, "ext" | "size">): boolean {
  const ext = (item.ext || "").toLowerCase();
  const limit = UNCOMPRESSED_AUDIO_EXT.has(ext)
    ? MAX_WEBAUDIO_UNCOMPRESSED_BYTES
    : MAX_WEBAUDIO_COMPRESSED_BYTES;
  return item.size > 0 && item.size <= limit;
}

export function estimateAudioBufferBytes(buf: {
  numberOfChannels: number;
  length: number;
}): number {
  return Math.max(1, buf.numberOfChannels) * Math.max(0, buf.length) * 4;
}

export interface AudioPlaybackParams {
  volume: number;   // 0..200
  pitch: number;    // -12..12
  reverse: boolean;
  loop: boolean;
  trim?: TrimRange | null;
}

export interface AudioProgressInfo {
  key: string;
  currentSec: number;
  durationSec: number;
  fraction: number; // 0..1 across full clip
}

/**
 * Pure 16-bit PCM RIFF/WAVE encoder for OfflineAudioContext rendered buffers.
 */
export function encodeAudioBufferToWav(buffer: {
  numberOfChannels: number;
  sampleRate: number;
  length: number;
  getChannelData: (ch: number) => Float32Array;
}): Uint8Array {
  const numChannels = Math.max(1, Math.min(2, buffer.numberOfChannels));
  const sampleRate = Math.round(buffer.sampleRate);
  const numFrames = buffer.length;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataBytes = numFrames * blockAlign;
  const totalBytes = 44 + dataBytes;

  const out = new ArrayBuffer(totalBytes);
  const view = new DataView(out);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c]![i] || 0));
      const int16 = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      view.setInt16(offset, int16, true);
      offset += 2;
    }
  }

  return new Uint8Array(out);
}

function createReversedBuffer(ctx: BaseAudioContext, buf: AudioBuffer): AudioBuffer {
  const rev = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const src = buf.getChannelData(ch);
    const dst = rev.getChannelData(ch);
    for (let i = 0, len = src.length; i < len; i++) {
      dst[i] = src[len - 1 - i]!;
    }
  }
  return rev;
}

interface CachedBufferEntry {
  buffer: AudioBuffer;
  bytes: number;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeEnvGain: GainNode | null = null;
  private activeBuffer: AudioBuffer | null = null;
  private activeStreamEl: HTMLAudioElement | null = null;
  private streamRangeStart = 0;
  private streamRangeEnd = 0;
  private playingKey = "";
  private playStartedAt = 0;
  private playOffset = 0;
  private playRangeStart = 0;
  private playRangeEnd = 0;
  private isLooping = false;
  private isReversed = false;
  private currentPitch = 0;
  private playToken = 0;
  private rafId = 0;
  private idlePurgeTimer = 0;

  private bufferCache = new Map<string, CachedBufferEntry>();
  private bufferCacheBytes = 0;

  private onProgress?: (info: AudioProgressInfo | null) => void;
  private onStateChange?: (playingKey: string) => void;
  private onDecoded?: (item: AssetItem, peaks: number[], duration: number) => void;
  private resolveAudioProxy?: (item: AssetItem) => Promise<string | null>;

  constructor(callbacks?: {
    onProgress?: (info: AudioProgressInfo | null) => void;
    onStateChange?: (playingKey: string) => void;
    onDecoded?: (item: AssetItem, peaks: number[], duration: number) => void;
    resolveAudioProxy?: (item: AssetItem) => Promise<string | null>;
  }) {
    this.onProgress = callbacks?.onProgress;
    this.onStateChange = callbacks?.onStateChange;
    this.onDecoded = callbacks?.onDecoded;
    this.resolveAudioProxy = callbacks?.resolveAudioProxy;
  }

  getPlayingKey(): string {
    return this.playingKey;
  }

  getActiveDuration(): number {
    if (this.activeStreamEl && isFinite(this.activeStreamEl.duration) && this.activeStreamEl.duration > 0) {
      return this.activeStreamEl.duration;
    }
    return this.activeBuffer ? this.activeBuffer.duration : 0;
  }

  private ensureContext(volumePct: number): AudioContext {
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = Math.max(0, Math.min(2, volumePct / 100));
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setVolume(volumePct: number): void {
    const target = Math.max(0, Math.min(2, volumePct / 100));
    if (this.activeStreamEl) {
      this.activeStreamEl.volume = Math.max(0, Math.min(1, target));
    }
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(target, now, 0.008);
  }

  setPitch(semitones: number): void {
    this.currentPitch = semitones;
    const rate = Math.pow(2, semitones / 12);
    if (this.activeSource) {
      this.activeSource.playbackRate.value = rate;
    }
    if (this.activeStreamEl) {
      try {
        (this.activeStreamEl as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false;
        this.activeStreamEl.playbackRate = Math.max(0.25, Math.min(4, rate));
      } catch {
        // ignore unsupported browser playbackRate bounds
      }
    }
  }

  private putBufferCache(key: string, buf: AudioBuffer): void {
    const bytes = estimateAudioBufferBytes(buf);
    if (bytes > MAX_BUFFER_CACHE_BYTES) return; // Don't pin huge single tracks in cache

    const prev = this.bufferCache.get(key);
    if (prev) {
      this.bufferCacheBytes -= prev.bytes;
      this.bufferCache.delete(key);
    }

    while (
      this.bufferCache.size > 0 &&
      (this.bufferCache.size >= MAX_BUFFER_CACHE_COUNT ||
        this.bufferCacheBytes + bytes > MAX_BUFFER_CACHE_BYTES)
    ) {
      const oldestKey = this.bufferCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.bufferCache.get(oldestKey);
      if (oldest) this.bufferCacheBytes -= oldest.bytes;
      this.bufferCache.delete(oldestKey);
    }

    this.bufferCache.set(key, { buffer: buf, bytes });
    this.bufferCacheBytes += bytes;
  }

  private scheduleIdlePurge(): void {
    if (this.idlePurgeTimer) clearTimeout(this.idlePurgeTimer);
    this.idlePurgeTimer = window.setTimeout(() => {
      this.idlePurgeTimer = 0;
      if (!this.playingKey) {
        this.bufferCache.clear();
        this.bufferCacheBytes = 0;
      }
    }, IDLE_PURGE_MS);
  }

  async decodeItem(item: AssetItem): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(item.path);
    if (cached) {
      // Refresh LRU position
      this.bufferCache.delete(item.path);
      this.bufferCache.set(item.path, cached);
      return cached.buffer;
    }

    const ctx = this.ensureContext(100);
    const nb = getNodeBridge();
    let arrBuf: ArrayBuffer;
    if (nb && !/^(data:|blob:|https?:)/i.test(item.path)) {
      const raw = await nb.fs.promises.readFile(item.path);
      arrBuf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    } else {
      const resp = await fetch(toFileUrl(item.path));
      arrBuf = await resp.arrayBuffer();
    }
    const decoded = await ctx.decodeAudioData(arrBuf);
    this.putBufferCache(item.path, decoded);

    if (this.onDecoded) {
      const peaks = extractPeaksFromAudioBuffer(decoded, DEFAULT_WAVEFORM_BINS);
      this.onDecoded(item, peaks, decoded.duration);
    }
    return decoded;
  }

  private teardownStreamEl(): void {
    if (!this.activeStreamEl) return;
    const el = this.activeStreamEl;
    this.activeStreamEl = null;
    try {
      el.onended = null;
      el.onerror = null;
      el.pause();
      el.removeAttribute("src");
      el.load();
    } catch {
      // ignore teardown errors
    }
  }

  stop(silentFade = true): void {
    this.playToken++;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;

    this.teardownStreamEl();

    if (this.activeSource) {
      const src = this.activeSource;
      const env = this.activeEnvGain;
      this.activeSource = null;
      this.activeEnvGain = null;
      src.onended = null;

      if (silentFade && env && this.ctx) {
        try {
          const now = this.ctx.currentTime;
          env.gain.cancelScheduledValues(now);
          env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), now);
          env.gain.linearRampToValueAtTime(0.0001, now + RAMP_SEC);
          src.stop(now + RAMP_SEC + 0.004);
          window.setTimeout(() => {
            try {
              src.disconnect();
              env.disconnect();
            } catch {
              // ignore
            }
          }, 25);
        } catch {
          try {
            src.stop();
            src.disconnect();
            env.disconnect();
          } catch {
            // ignore
          }
        }
      } else {
        try {
          src.stop();
          src.disconnect();
          env?.disconnect();
        } catch {
          // ignore
        }
      }
    }

    const hadKey = this.playingKey !== "";
    this.playingKey = "";
    this.activeBuffer = null;
    this.playOffset = 0;
    if (this.onProgress) this.onProgress(null);
    if (hadKey && this.onStateChange) this.onStateChange("");
    this.scheduleIdlePurge();
  }

  private playStreamingFallback(
    item: AssetItem,
    startSec: number,
    params: AudioPlaybackParams,
    token: number,
    sourcePathOverride?: string
  ): void {
    const el = document.createElement("audio");
    el.preload = "metadata";
    el.volume = Math.max(0, Math.min(1, params.volume / 100));
    el.loop = params.loop;
    const rate = Math.pow(2, params.pitch / 12);
    try {
      (el as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false;
      el.playbackRate = Math.max(0.25, Math.min(4, rate));
    } catch {
      // ignore
    }

    this.activeStreamEl = el;
    this.isLooping = params.loop;
    this.currentPitch = params.pitch;

    const hasTrim =
      params.trim &&
      params.trim.key === item.key &&
      params.trim.outSec > params.trim.inSec + 0.02;

    el.addEventListener(
      "loadedmetadata",
      () => {
        if (token !== this.playToken || this.activeStreamEl !== el) return;
        const dur = isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        if (dur > 0) item.duration = dur;
        this.streamRangeStart = hasTrim ? Math.max(0, Math.min(dur - 0.05, params.trim!.inSec)) : 0;
        this.streamRangeEnd = hasTrim ? Math.max(this.streamRangeStart + 0.05, Math.min(dur, params.trim!.outSec)) : dur;
        const seekTo = Math.max(this.streamRangeStart, Math.min(this.streamRangeEnd || dur, startSec || this.streamRangeStart));
        if (seekTo > 0) {
          try {
            el.currentTime = seekTo;
          } catch {
            // ignore
          }
        }
      },
      { once: true }
    );

    el.onended = () => {
      if (token === this.playToken) this.stop(false);
    };
    el.onerror = () => {
      if (token === this.playToken) this.stop(false);
    };

    el.src = toFileUrl(sourcePathOverride || item.path);
    const p = el.play();
    if (p && typeof p.catch === "function") {
      p.catch(() => {
        if (token === this.playToken) this.stop(false);
      });
    }
    this.tickStreamProgress();
  }

  private tickStreamProgress(): void {
    const el = this.activeStreamEl;
    if (!el || !this.playingKey) return;
    const dur = isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    const cur = el.currentTime || 0;

    if (this.streamRangeEnd > 0 && cur >= this.streamRangeEnd) {
      if (this.isLooping) {
        try {
          el.currentTime = this.streamRangeStart;
        } catch {
          // ignore
        }
      } else {
        this.stop(false);
        return;
      }
    }

    if (this.onProgress && dur > 0) {
      this.onProgress({
        key: this.playingKey,
        currentSec: cur,
        durationSec: dur,
        fraction: Math.max(0, Math.min(1, cur / dur))
      });
    }
    this.rafId = requestAnimationFrame(() => this.tickStreamProgress());
  }

  async play(item: AssetItem, startSec: number, params: AudioPlaybackParams): Promise<void> {
    if (!item || item.kind !== "audio") return;
    if (this.idlePurgeTimer) {
      clearTimeout(this.idlePurgeTimer);
      this.idlePurgeTimer = 0;
    }
    this.stop(true);
    const token = ++this.playToken;
    this.playingKey = item.key;
    if (this.onStateChange) this.onStateChange(item.key);

    // Exotic audio formats not natively decoded by Chromium (.wma, .ac3, .amr, .caf, 24-bit .aiff)
    if (!NATIVE_BROWSER_AUDIO_EXT.has(item.ext) && this.resolveAudioProxy) {
      const proxyPath = await this.resolveAudioProxy(item);
      if (token !== this.playToken) return;
      if (proxyPath) {
        this.playStreamingFallback(item, startSec, params, token, proxyPath);
        return;
      }
    }

    // Large audio files (>6 MB compressed or >24 MB WAV) stream via HTML5 <audio> with <5 MB RAM
    if (!shouldUseWebAudioDecode(item)) {
      this.playStreamingFallback(item, startSec, params, token);
      return;
    }

    try {
      const rawBuf = await this.decodeItem(item);
      if (token !== this.playToken) return;

      const ctx = this.ensureContext(params.volume);
      const buf = params.reverse ? createReversedBuffer(ctx, rawBuf) : rawBuf;
      this.activeBuffer = buf;
      this.isReversed = params.reverse;
      this.currentPitch = params.pitch;
      this.isLooping = params.loop;

      const hasTrim =
        params.trim &&
        params.trim.key === item.key &&
        params.trim.outSec > params.trim.inSec + 0.02;
      const rangeStart = hasTrim ? Math.max(0, Math.min(buf.duration - 0.02, params.trim!.inSec)) : 0;
      const rangeEnd = hasTrim ? Math.max(rangeStart + 0.02, Math.min(buf.duration, params.trim!.outSec)) : buf.duration;

      const clampedVisual = Math.max(rangeStart, Math.min(rangeEnd - 0.01, startSec || rangeStart));
      const bufStart = params.reverse ? Math.max(0, buf.duration - rangeEnd) : rangeStart;
      const bufEnd = params.reverse ? Math.max(bufStart + 0.02, buf.duration - rangeStart) : rangeEnd;
      const bufOffset = params.reverse
        ? Math.max(bufStart, Math.min(bufEnd - 0.01, buf.duration - clampedVisual))
        : clampedVisual;

      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.pow(2, params.pitch / 12);
      src.loop = params.loop;
      if (params.loop) {
        src.loopStart = bufStart;
        src.loopEnd = bufEnd;
      }

      const env = ctx.createGain();
      const now = ctx.currentTime;
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(1.0, now + RAMP_SEC);

      this.setVolume(params.volume);
      src.connect(env);
      env.connect(this.masterGain!);

      this.activeSource = src;
      this.activeEnvGain = env;
      this.playStartedAt = now;
      this.playOffset = bufOffset;
      this.playRangeStart = bufStart;
      this.playRangeEnd = bufEnd;

      src.onended = () => {
        if (token === this.playToken) {
          this.stop(false);
        }
      };

      if (params.loop) {
        src.start(now, bufOffset);
      } else {
        const playDur = Math.max(0.01, bufEnd - bufOffset);
        src.start(now, bufOffset, playDur);
      }

      this.tickProgress();
    } catch (err) {
      if (token === this.playToken && this.resolveAudioProxy) {
        const proxyPath = await this.resolveAudioProxy(item).catch(() => null);
        if (token === this.playToken && proxyPath) {
          this.playStreamingFallback(item, startSec, params, token, proxyPath);
          return;
        }
      }
      if (token === this.playToken) {
        this.stop(false);
      }
      throw err;
    }
  }

  private tickProgress(): void {
    if (!this.activeSource || !this.activeBuffer || !this.ctx || !this.playingKey) return;
    const rate = Math.pow(2, this.currentPitch / 12);
    const elapsed = (this.ctx.currentTime - this.playStartedAt) * rate;
    const span = Math.max(0.01, this.playRangeEnd - this.playRangeStart);
    let bufPos = this.playOffset + elapsed;
    if (this.isLooping && bufPos >= this.playRangeEnd) {
      bufPos = this.playRangeStart + ((bufPos - this.playRangeStart) % span);
    } else {
      bufPos = Math.min(this.playRangeEnd, bufPos);
    }

    const visualSec = this.isReversed
      ? Math.max(0, this.activeBuffer.duration - bufPos)
      : bufPos;
    const fraction =
      this.activeBuffer.duration > 0 ? Math.max(0, Math.min(1, visualSec / this.activeBuffer.duration)) : 0;

    if (this.onProgress) {
      this.onProgress({
        key: this.playingKey,
        currentSec: visualSec,
        durationSec: this.activeBuffer.duration,
        fraction
      });
    }

    this.rafId = requestAnimationFrame(() => this.tickProgress());
  }

  /**
   * Renders pitch-shifted, reversed, and/or trimmed audio offline into a lossless 16-bit PCM WAV
   * stored inside `<dataDir>/renders/` so Premiere Pro receives the exact processed audio.
   * Skips baking for huge tracks (> Web Audio safe RAM ceiling) to prevent OOM freezes.
   */
  async bakeProcessedWav(
    item: AssetItem,
    paths: StoragePaths | null,
    opts: { pitch: number; reverse: boolean; volume: number; trim?: TrimRange | null }
  ): Promise<string | null> {
    const nb = getNodeBridge();
    if (!nb || !paths || item.kind !== "audio") return null;
    if (!shouldUseWebAudioDecode(item)) return null;

    const hasTrim = Boolean(
      opts.trim && opts.trim.key === item.key && opts.trim.outSec > opts.trim.inSec + 0.02
    );
    const needsBake = opts.pitch !== 0 || opts.reverse || hasTrim;
    if (!needsBake) return null;

    const sig = hashString(
      [
        item.key,
        item.size,
        Math.floor(item.mtime || 0),
        "p=" + opts.pitch,
        "r=" + (opts.reverse ? 1 : 0),
        "v=" + opts.volume,
        hasTrim ? `t=${opts.trim!.inSec.toFixed(3)}-${opts.trim!.outSec.toFixed(3)}` : "t=full"
      ].join("|")
    );

    const safeStem = item.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 48) || "clip";
    const suffixParts: string[] = [];
    if (opts.pitch !== 0) suffixParts.push((opts.pitch > 0 ? "p+" : "p") + opts.pitch + "st");
    if (opts.reverse) suffixParts.push("rev");
    if (hasTrim) suffixParts.push("trim");
    const fileName = `${safeStem}_${suffixParts.join("_")}_${sig.slice(0, 8)}.wav`;

    ensureDirSync(nb, paths.rendersDir);
    const outPath = nb.path.join(paths.rendersDir, fileName);
    if (nb.fs.existsSync(outPath)) {
      return outPath;
    }

    const rawBuf = await this.decodeItem(item);
    const sampleRate = rawBuf.sampleRate;
    const channels = Math.max(1, Math.min(2, rawBuf.numberOfChannels));

    const trimStart = hasTrim ? Math.max(0, Math.min(rawBuf.duration - 0.02, opts.trim!.inSec)) : 0;
    const trimEnd = hasTrim ? Math.max(trimStart + 0.02, Math.min(rawBuf.duration, opts.trim!.outSec)) : rawBuf.duration;

    const startFrame = Math.floor(trimStart * sampleRate);
    const endFrame = Math.min(rawBuf.length, Math.ceil(trimEnd * sampleRate));
    const sliceFrames = Math.max(1, endFrame - startFrame);

    const OfflineAC =
      window.OfflineAudioContext ||
      (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;

    const rate = Math.pow(2, opts.pitch / 12);
    const outputFrames = Math.max(1, Math.ceil(sliceFrames / rate));
    const offline = new OfflineAC(channels, outputFrames, sampleRate);

    const workBuf = offline.createBuffer(channels, sliceFrames, sampleRate);
    for (let ch = 0; ch < channels; ch++) {
      const src = rawBuf.getChannelData(ch);
      const dst = workBuf.getChannelData(ch);
      if (opts.reverse) {
        for (let i = 0; i < sliceFrames; i++) {
          dst[i] = src[endFrame - 1 - i]!;
        }
      } else {
        for (let i = 0; i < sliceFrames; i++) {
          dst[i] = src[startFrame + i]!;
        }
      }
    }

    const source = offline.createBufferSource();
    source.buffer = workBuf;
    source.playbackRate.value = rate;

    const gain = offline.createGain();
    gain.gain.value = Math.max(0, Math.min(2, opts.volume / 100));
    source.connect(gain);
    gain.connect(offline.destination);
    source.start(0);

    const rendered = await offline.startRendering();
    const wavBytes = encodeAudioBufferToWav(rendered);
    await nb.fs.promises.writeFile(outPath, wavBytes);
    return outPath;
  }
}
