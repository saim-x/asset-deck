import type { AssetItem, TrimRange } from "../types";
import type { StoragePaths } from "../state/config";
import { ensureDirSync, getNodeBridge, hashString, toFileUrl } from "./platform";
import { DEFAULT_WAVEFORM_BINS, extractPeaksFromAudioBuffer } from "./waveform";

const MAX_BUFFER_CACHE = 20;
const RAMP_SEC = 0.005; // 5ms anti-click envelope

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
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true);  // PCM format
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

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeEnvGain: GainNode | null = null;
  private activeBuffer: AudioBuffer | null = null;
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
  private bufferCache = new Map<string, AudioBuffer>();

  private onProgress?: (info: AudioProgressInfo | null) => void;
  private onStateChange?: (playingKey: string) => void;
  private onDecoded?: (item: AssetItem, peaks: number[], duration: number) => void;

  constructor(callbacks?: {
    onProgress?: (info: AudioProgressInfo | null) => void;
    onStateChange?: (playingKey: string) => void;
    onDecoded?: (item: AssetItem, peaks: number[], duration: number) => void;
  }) {
    this.onProgress = callbacks?.onProgress;
    this.onStateChange = callbacks?.onStateChange;
    this.onDecoded = callbacks?.onDecoded;
  }

  getPlayingKey(): string {
    return this.playingKey;
  }

  getActiveDuration(): number {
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
    if (!this.ctx || !this.masterGain) return;
    const target = Math.max(0, Math.min(2, volumePct / 100));
    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(target, now, 0.008);
  }

  setPitch(semitones: number): void {
    this.currentPitch = semitones;
    if (this.activeSource) {
      this.activeSource.playbackRate.value = Math.pow(2, semitones / 12);
    }
  }

  async decodeItem(item: AssetItem): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(item.path);
    if (cached) return cached;

    const ctx = this.ensureContext(100);
    const nb = getNodeBridge();
    let arrBuf: ArrayBuffer;
    if (nb && !/^(data:|blob:|https?:)/i.test(item.path)) {
      const raw = nb.fs.readFileSync(item.path);
      arrBuf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    } else {
      const resp = await fetch(toFileUrl(item.path));
      arrBuf = await resp.arrayBuffer();
    }
    const decoded = await ctx.decodeAudioData(arrBuf);
    if (this.bufferCache.size >= MAX_BUFFER_CACHE) {
      const firstKey = this.bufferCache.keys().next().value;
      if (firstKey) this.bufferCache.delete(firstKey);
    }
    this.bufferCache.set(item.path, decoded);

    if (this.onDecoded) {
      const peaks = extractPeaksFromAudioBuffer(decoded, DEFAULT_WAVEFORM_BINS);
      this.onDecoded(item, peaks, decoded.duration);
    }
    return decoded;
  }

  stop(silentFade = true): void {
    this.playToken++;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;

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
  }

  async play(item: AssetItem, startSec: number, params: AudioPlaybackParams): Promise<void> {
    if (!item || item.kind !== "audio") return;
    this.stop(true);
    const token = ++this.playToken;
    this.playingKey = item.key;
    if (this.onStateChange) this.onStateChange(item.key);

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

      // Map desired visual time into buffer offset (accounting for reversal)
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
   * stored inside `<dataDir>/renders/` so Premiere Pro receives the exact processed audio!
   */
  async bakeProcessedWav(
    item: AssetItem,
    paths: StoragePaths | null,
    opts: { pitch: number; reverse: boolean; volume: number; trim?: TrimRange | null }
  ): Promise<string | null> {
    const nb = getNodeBridge();
    if (!nb || !paths || item.kind !== "audio") return null;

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

    // Slice exact trim window first (then reverse if requested)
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
    nb.fs.writeFileSync(outPath, wavBytes);
    return outPath;
  }
}
