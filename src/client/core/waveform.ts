export const DEFAULT_WAVEFORM_BINS = 96;

/**
 * Extracts compact normalized amplitude peaks (0..255) from a Float32 PCM array.
 * Uses a hybrid peak + RMS weighting so both sharp transients (SFX hits) and
 * sustained textures read cleanly at small thumbnail sizes.
 */
export function extractPeaksFromChannelData(
  samples: Float32Array,
  bins = DEFAULT_WAVEFORM_BINS
): number[] {
  const count = Math.max(8, Math.min(256, Math.round(bins)));
  const len = samples.length;
  if (len === 0) {
    return new Array<number>(count).fill(0);
  }

  const raw = new Float32Array(count);
  const blockSize = len / count;
  let globalMax = 0;

  for (let b = 0; b < count; b++) {
    const start = Math.floor(b * blockSize);
    const end = Math.min(len, Math.max(start + 1, Math.floor((b + 1) * blockSize)));
    // Stride large blocks cleanly so long audio files stay sub-millisecond
    const stride = Math.max(1, Math.floor((end - start) / 256));
    let peak = 0;
    let sumSq = 0;
    let sampled = 0;

    for (let i = start; i < end; i += stride) {
      const v = Math.abs(samples[i]!);
      if (v > peak) peak = v;
      sumSq += v * v;
      sampled++;
    }

    const rms = sampled > 0 ? Math.sqrt(sumSq / sampled) : 0;
    const weighted = peak * 0.68 + rms * 0.32;
    raw[b] = weighted;
    if (weighted > globalMax) globalMax = weighted;
  }

  const norm = globalMax > 0.0001 ? 1 / globalMax : 0;
  const out = new Array<number>(count);
  for (let b = 0; b < count; b++) {
    // Mild perceptual curve (sqrt^0.75) so quiet tails stay legible without clipping loud hits
    const scaled = norm > 0 ? Math.pow(raw[b]! * norm, 0.82) : 0;
    out[b] = Math.max(0, Math.min(255, Math.round(scaled * 255)));
  }
  return out;
}

export function extractPeaksFromAudioBuffer(
  buffer: Pick<AudioBuffer, "numberOfChannels" | "length" | "getChannelData">,
  bins = DEFAULT_WAVEFORM_BINS
): number[] {
  const count = Math.max(8, Math.min(256, Math.round(bins)));
  const channels = buffer.numberOfChannels;
  const len = buffer.length;
  if (channels <= 0 || len === 0) {
    return new Array<number>(count).fill(0);
  }
  if (channels === 1) {
    return extractPeaksFromChannelData(buffer.getChannelData(0), count);
  }

  // Zero-allocation stereo peak extraction (never copy full PCM into a temporary Float32Array)
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.getChannelData(1);
  const raw = new Float32Array(count);
  const blockSize = len / count;
  let globalMax = 0;

  for (let b = 0; b < count; b++) {
    const start = Math.floor(b * blockSize);
    const end = Math.min(len, Math.max(start + 1, Math.floor((b + 1) * blockSize)));
    const stride = Math.max(1, Math.floor((end - start) / 256));
    let peak = 0;
    let sumSq = 0;
    let sampled = 0;

    for (let i = start; i < end; i += stride) {
      const v = Math.abs((ch0[i]! + ch1[i]!) * 0.5);
      if (v > peak) peak = v;
      sumSq += v * v;
      sampled++;
    }

    const rms = sampled > 0 ? Math.sqrt(sumSq / sampled) : 0;
    const weighted = peak * 0.68 + rms * 0.32;
    raw[b] = weighted;
    if (weighted > globalMax) globalMax = weighted;
  }

  const norm = globalMax > 0.0001 ? 1 / globalMax : 0;
  const out = new Array<number>(count);
  for (let b = 0; b < count; b++) {
    const scaled = norm > 0 ? Math.pow(raw[b]! * norm, 0.82) : 0;
    out[b] = Math.max(0, Math.min(255, Math.round(scaled * 255)));
  }
  return out;
}

export interface WaveformDrawOptions {
  progress?: number; // 0..1
  inFrac?: number;   // 0..1
  outFrac?: number;  // 0..1
  active?: boolean;
  compact?: boolean;
}

export function drawWaveformCanvas(
  canvas: HTMLCanvasElement,
  peaks: number[],
  opts: WaveformDrawOptions = {}
): void {
  const cssW = canvas.clientWidth || canvas.width || 96;
  const cssH = canvas.clientHeight || canvas.height || 48;
  if (cssW <= 0 || cssH <= 0) return;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const n = peaks.length;
  if (n === 0) {
    ctx.restore();
    return;
  }

  const padX = opts.compact ? 4 : 6;
  const padY = opts.compact ? 5 : 6;
  const drawW = Math.max(8, cssW - padX * 2);
  const drawH = Math.max(8, cssH - padY * 2);
  const midY = cssH * 0.5;

  const progress =
    typeof opts.progress === "number" && opts.progress >= 0
      ? Math.min(1, opts.progress)
      : -1;
  const hasTrim =
    typeof opts.inFrac === "number" &&
    typeof opts.outFrac === "number" &&
    (opts.inFrac > 0.005 || opts.outFrac < 0.995);
  const inFrac = hasTrim ? Math.max(0, Math.min(1, opts.inFrac!)) : 0;
  const outFrac = hasTrim ? Math.max(inFrac, Math.min(1, opts.outFrac!)) : 1;

  // Trim region subtle tint
  if (hasTrim) {
    const x0 = padX + inFrac * drawW;
    const x1 = padX + outFrac * drawW;
    ctx.fillStyle = "rgba(76, 178, 109, 0.08)";
    ctx.fillRect(x0, 0, Math.max(1, x1 - x0), cssH);
  }

  // Subtle center baseline
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  ctx.fillRect(padX, Math.round(midY) - 0.5, drawW, 1);

  // Determine bar density cleanly for the width
  const desiredPitch = opts.compact ? 3 : 3.5;
  const barCount = Math.max(16, Math.min(n, Math.floor(drawW / desiredPitch)));
  const stepX = drawW / barCount;
  const barW = Math.max(1.5, Math.min(2.4, stepX - 1.1));

  for (let i = 0; i < barCount; i++) {
    const frac = barCount > 1 ? i / (barCount - 1) : 0;
    const srcIdx = Math.min(n - 1, Math.floor((i / barCount) * n));
    const amp = (peaks[srcIdx] || 0) / 255;
    const barH = Math.max(2, amp * drawH);
    const x = padX + i * stepX + (stepX - barW) * 0.5;
    const y = midY - barH * 0.5;

    const outsideTrim = hasTrim && (frac < inFrac || frac > outFrac);
    if (outsideTrim) {
      ctx.fillStyle = "rgba(180, 182, 190, 0.14)";
    } else if (progress >= 0 && frac <= progress) {
      ctx.fillStyle = "#4cb26d";
    } else if (opts.active) {
      ctx.fillStyle = "rgba(216, 218, 226, 0.54)";
    } else {
      ctx.fillStyle = "rgba(196, 198, 208, 0.36)";
    }

    ctx.fillRect(x, y, barW, barH);
  }

  // Crisp playhead line when playing/scrubbing
  if (progress >= 0) {
    const px = padX + progress * drawW;
    ctx.fillStyle = "#58c27a";
    ctx.fillRect(Math.round(px) - 0.75, 2, 1.5, cssH - 4);
  }

  ctx.restore();
}
