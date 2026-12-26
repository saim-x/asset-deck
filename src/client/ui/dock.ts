import type { AppState, AssetItem, TrimRange } from "../types";
import { formatBytes, formatDuration } from "../core/platform";
import { drawWaveformCanvas } from "../core/waveform";
import { svgPause, svgPlay } from "./icons";

export interface DockElements {
  playBtn: HTMLButtonElement;
  nameEl: HTMLElement;
  metaEl: HTMLElement;
  badgeEl: HTMLElement;
  scrubberEl: HTMLElement;
  waveCanvas: HTMLCanvasElement;
  progressFill: HTMLElement;
  trimInHandle: HTMLElement;
  trimOutHandle: HTMLElement;
  trimResetBtn: HTMLButtonElement;
  volSlider: HTMLInputElement;
  volVal: HTMLElement;
  pitchSlider: HTMLInputElement;
  pitchVal: HTMLElement;
  reverseBtn: HTMLButtonElement;
  loopBtn: HTMLButtonElement;
  withAudioBtn: HTMLButtonElement;
  insertModeBtn: HTMLButtonElement;
  freeTrackBtn: HTMLButtonElement;
  batchLayoutBtn: HTMLButtonElement;
  paramsResetBtn: HTMLButtonElement;
  insertBtn: HTMLButtonElement;
}

export interface DockCallbacks {
  onTogglePlay: () => void;
  onSeekFraction: (frac: number) => void;
  onTrimChange: (trim: TrimRange | null) => void;
  onVolumeChange: (vol: number) => void;
  onPitchChange: (pitch: number) => void;
  onToggleReverse: () => void;
  onToggleLoop: () => void;
  onToggleWithAudio: () => void;
  onToggleInsertMode: () => void;
  onToggleFreeTrack: () => void;
  onToggleBatchLayout: () => void;
  onResetParams: () => void;
  onInsert: () => void;
}

export class PreviewDock {
  private els: DockElements;
  private cb: DockCallbacks;
  private currentItem: AssetItem | null = null;
  private currentPeaks: number[] | null = null;
  private currentTrim: TrimRange | null = null;
  private currentProgress = -1;
  private selectedCount = 0;

  constructor(els: DockElements, cb: DockCallbacks) {
    this.els = els;
    this.cb = cb;
    this.bindEvents();
  }

  private bindEvents(): void {
    this.els.playBtn.addEventListener("click", () => this.cb.onTogglePlay());

    // Scrubber click & drag (pointer capture)
    let draggingScrub = false;
    const seekFromPointer = (clientX: number) => {
      if (!this.currentItem || this.currentItem.kind !== "audio") return;
      const rect = this.els.scrubberEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      this.cb.onSeekFraction(frac);
    };

    this.els.scrubberEl.addEventListener("pointerdown", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest(".trim-handle")) return;
      if (!this.currentItem || this.currentItem.kind !== "audio") return;
      draggingScrub = true;
      seekFromPointer(e.clientX);
      try {
        this.els.scrubberEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore in headless tests
      }
    });
    this.els.scrubberEl.addEventListener("pointermove", (e) => {
      if (!draggingScrub) return;
      seekFromPointer(e.clientX);
    });
    const endScrub = () => {
      draggingScrub = false;
    };
    this.els.scrubberEl.addEventListener("pointerup", endScrub);
    this.els.scrubberEl.addEventListener("pointercancel", endScrub);

    // Draggable In / Out trim handles
    this.bindTrimHandle(this.els.trimInHandle, "in");
    this.bindTrimHandle(this.els.trimOutHandle, "out");

    this.els.trimResetBtn.addEventListener("click", () => {
      this.cb.onTrimChange(null);
    });

    this.els.volSlider.addEventListener("input", () => {
      const v = parseInt(this.els.volSlider.value, 10);
      this.els.volVal.textContent = v + "%";
      this.cb.onVolumeChange(v);
    });

    this.els.pitchSlider.addEventListener("input", () => {
      const p = parseInt(this.els.pitchSlider.value, 10);
      this.els.pitchVal.textContent = (p > 0 ? "+" : "") + p;
      this.cb.onPitchChange(p);
    });

    this.els.reverseBtn.addEventListener("click", () => this.cb.onToggleReverse());
    this.els.loopBtn.addEventListener("click", () => this.cb.onToggleLoop());
    this.els.withAudioBtn.addEventListener("click", () => this.cb.onToggleWithAudio());
    this.els.insertModeBtn.addEventListener("click", () => this.cb.onToggleInsertMode());
    this.els.freeTrackBtn.addEventListener("click", () => this.cb.onToggleFreeTrack());
    this.els.batchLayoutBtn.addEventListener("click", () => this.cb.onToggleBatchLayout());
    this.els.paramsResetBtn.addEventListener("click", () => this.cb.onResetParams());
    this.els.insertBtn.addEventListener("click", () => this.cb.onInsert());
  }

  private bindTrimHandle(handleEl: HTMLElement, side: "in" | "out"): void {
    let dragging = false;

    const updateFromClientX = (clientX: number) => {
      const item = this.currentItem;
      if (!item || !item.duration || item.duration <= 0.15) return;
      const rect = this.els.scrubberEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const dur = item.duration;
      const minSpan = Math.min(0.15, dur * 0.1);

      let inSec = this.currentTrim && this.currentTrim.key === item.key ? this.currentTrim.inSec : 0;
      let outSec = this.currentTrim && this.currentTrim.key === item.key ? this.currentTrim.outSec : dur;

      if (side === "in") {
        inSec = Math.max(0, Math.min(outSec - minSpan, frac * dur));
      } else {
        outSec = Math.min(dur, Math.max(inSec + minSpan, frac * dur));
      }

      if (inSec <= 0.02 && outSec >= dur - 0.02) {
        this.cb.onTrimChange(null);
      } else {
        this.cb.onTrimChange({ key: item.key, inSec, outSec, duration: dur });
      }
    };

    handleEl.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      dragging = true;
      handleEl.classList.add("dragging");
      try {
        handleEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });
    handleEl.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      updateFromClientX(e.clientX);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      handleEl.classList.remove("dragging");
    };
    handleEl.addEventListener("pointerup", endDrag);
    handleEl.addEventListener("pointercancel", endDrag);

    handleEl.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      this.cb.onTrimChange(null);
    });
  }

  syncState(
    state: AppState,
    selectedItem: AssetItem | null,
    selectedCount: number,
    peaks: number[] | null,
    trim: TrimRange | null,
    isPlaying: boolean
  ): void {
    this.currentItem = selectedItem;
    this.selectedCount = selectedCount;
    this.currentPeaks = peaks;
    this.currentTrim = trim && selectedItem && trim.key === selectedItem.key ? trim : null;

    this.els.volSlider.value = String(state.volume);
    this.els.volVal.textContent = state.volume + "%";
    this.els.pitchSlider.value = String(state.pitch);
    this.els.pitchVal.textContent = (state.pitch > 0 ? "+" : "") + state.pitch;
    this.els.reverseBtn.classList.toggle("active", state.reverse);
    this.els.loopBtn.classList.toggle("active", state.loopAudio);
    this.els.withAudioBtn.classList.toggle("active", state.withAudio);

    const isRipple = state.settings.insertMode === "ripple";
    this.els.insertModeBtn.textContent = isRipple ? "Ripple" : "Over";
    this.els.insertModeBtn.title = isRipple
      ? "Insert mode: Ripple insert (shifts timeline)"
      : "Insert mode: Overwrite at playhead";
    this.els.insertModeBtn.classList.toggle("active", isRipple);

    this.els.freeTrackBtn.textContent = state.settings.useFreeTrack ? "Safe" : "Target";
    this.els.freeTrackBtn.title = state.settings.useFreeTrack
      ? "Track placement: First unlocked free track"
      : "Track placement: Targeted track";
    this.els.freeTrackBtn.classList.toggle("active", state.settings.useFreeTrack);

    // Multi-select batch mode controls
    const isBatch = selectedCount > 1;
    this.els.batchLayoutBtn.hidden = !isBatch;
    this.els.batchLayoutBtn.textContent = state.batchLayout === "stacked" ? "Stack" : "Seq";
    this.els.batchLayoutBtn.title =
      state.batchLayout === "stacked"
        ? "Batch layout: Stacked across tracks"
        : "Batch layout: Sequential end-to-end";

    this.els.insertBtn.disabled = selectedCount === 0;
    this.els.insertBtn.textContent = isBatch ? `Insert ${selectedCount}` : "Insert";

    this.els.playBtn.disabled = !selectedItem || selectedItem.kind !== "audio";
    this.els.playBtn.innerHTML = isPlaying ? svgPause(11) : svgPlay(11);

    if (!selectedItem) {
      this.els.nameEl.textContent = "No selection";
      this.els.metaEl.textContent = "";
      this.els.badgeEl.hidden = true;
      this.els.trimResetBtn.hidden = true;
      this.els.scrubberEl.classList.remove("has-waveform", "can-trim");
      this.els.progressFill.style.transform = "scaleX(0)";
      return;
    }

    this.els.nameEl.textContent = isBatch
      ? `${selectedItem.name} (+${selectedCount - 1} more)`
      : selectedItem.name;
    this.els.nameEl.title = selectedItem.fileName;

    const hasTrim = Boolean(this.currentTrim);
    const willBake =
      selectedItem.kind === "audio" &&
      state.settings.bakeAudioEffects &&
      (state.pitch !== 0 || state.reverse || hasTrim);

    if (hasTrim && this.currentTrim) {
      this.els.metaEl.textContent = `${formatDuration(this.currentTrim.inSec)} – ${formatDuration(this.currentTrim.outSec)}`;
    } else {
      const parts = [selectedItem.ext.slice(1).toUpperCase()];
      if (selectedItem.duration && selectedItem.duration > 0) {
        parts.push(formatDuration(selectedItem.duration));
      }
      parts.push(formatBytes(selectedItem.size));
      this.els.metaEl.textContent = parts.join(" · ");
    }

    if (willBake) {
      this.els.badgeEl.hidden = false;
      this.els.badgeEl.textContent = hasTrim && state.pitch === 0 && !state.reverse ? "Trim" : "Bake WAV";
    } else if (hasTrim) {
      this.els.badgeEl.hidden = false;
      this.els.badgeEl.textContent = "Trim";
    } else {
      this.els.badgeEl.hidden = true;
    }

    this.els.trimResetBtn.hidden = !hasTrim;

    const canTrim = Boolean(selectedItem.duration && selectedItem.duration > 0.15 && (selectedItem.kind === "audio" || selectedItem.kind === "video"));
    this.els.scrubberEl.classList.toggle("can-trim", canTrim);
    this.els.scrubberEl.classList.toggle("has-trim", hasTrim);
    this.els.scrubberEl.classList.toggle("has-waveform", Boolean(peaks && peaks.length > 0));

    this.updateTrimHandles();
    this.drawScrubber();
  }

  setProgress(fraction: number): void {
    this.currentProgress = fraction;
    if (this.currentPeaks && this.currentPeaks.length > 0) {
      this.drawScrubber();
    } else {
      const clamped = fraction < 0 ? 0 : Math.max(0, Math.min(1, fraction));
      this.els.progressFill.style.transform = `scaleX(${clamped.toFixed(4)})`;
    }
  }

  setPlayingIcon(playing: boolean): void {
    this.els.playBtn.innerHTML = playing ? svgPause(11) : svgPlay(11);
  }

  private updateTrimHandles(): void {
    const item = this.currentItem;
    const dur = item?.duration || 0;
    const inFrac = this.currentTrim && dur > 0 ? this.currentTrim.inSec / dur : 0;
    const outFrac = this.currentTrim && dur > 0 ? this.currentTrim.outSec / dur : 1;
    this.els.trimInHandle.style.left = `${(inFrac * 100).toFixed(2)}%`;
    this.els.trimOutHandle.style.left = `${(outFrac * 100).toFixed(2)}%`;
  }

  private drawScrubber(): void {
    if (!this.currentPeaks || this.currentPeaks.length === 0) return;
    const dur = this.currentItem?.duration || 0;
    const inFrac = this.currentTrim && dur > 0 ? this.currentTrim.inSec / dur : 0;
    const outFrac = this.currentTrim && dur > 0 ? this.currentTrim.outSec / dur : 1;
    drawWaveformCanvas(this.els.waveCanvas, this.currentPeaks, {
      progress: this.currentProgress,
      inFrac,
      outFrac,
      active: true,
      compact: true
    });
  }
}
