import type { AssetItem, HighlightRange, HoverMode, SearchMatch } from "../types";
import { formatBytes, formatDuration, toFileUrl } from "../core/platform";
import {
  getSpriteFrameCount,
  getSpriteTranslatePercent,
  isVerticalSpriteSheet,
  PLAYABLE_VIDEO_EXT
} from "../core/scanner";
import { drawWaveformCanvas } from "../core/waveform";
import { svgKindFallback, svgStar } from "./icons";

export interface CardContext {
  isSelected: (key: string) => boolean;
  isFavorite: (key: string) => boolean;
  isPlaying: (key: string) => boolean;
  getPlayingProgress: (key: string) => number; // -1 if not playing
  getPeaks: (item: AssetItem) => number[] | null;
  getHoverMode: () => HoverMode;
  getHoverDelayMs: () => number;
  getHoverVideoAudio: () => boolean;
  getVolume: () => number;
  showFolderInMeta: () => boolean;
  onSelect: (item: AssetItem, e: MouseEvent) => void;
  onInsert: (item: AssetItem) => void;
  onToggleFavorite: (key: string) => void;
  onContextMenu: (item: AssetItem, x: number, y: number) => void;
  onHoverAudioStart: (item: AssetItem) => void;
  onHoverAudioStop: (item: AssetItem) => void;
  onScrubAudio: (item: AssetItem, fraction: number) => void;
  onHoverActivity: (hovering: boolean) => void;
  resolveVideoProxy?: (item: AssetItem) => Promise<string | null>;
}

export class HoverVideoController {
  private hoverTimer = 0;
  private activeCard: HTMLElement | null = null;
  private activeThumb: HTMLElement | null = null;
  private activeVideo: HTMLVideoElement | null = null;
  private activeBar: HTMLElement | null = null;
  private activeFill: HTMLElement | null = null;
  private activeSpriteImg: HTMLImageElement | null = null;
  private spriteFrames = 10;
  private rafId = 0;
  private pendingSeekFrac = -1;
  private isSeeking = false;
  private mode: HoverMode = "scrub";

  stop(): void {
    if (this.hoverTimer) {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = 0;
    }
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.pendingSeekFrac = -1;
    this.isSeeking = false;

    if (this.activeSpriteImg) {
      this.activeSpriteImg.style.transform = "";
      this.activeSpriteImg = null;
    }
    if (this.activeBar) {
      this.activeBar.remove();
      this.activeBar = null;
      this.activeFill = null;
    }
    if (this.activeVideo) {
      try {
        this.activeVideo.pause();
        this.activeVideo.removeAttribute("src");
        this.activeVideo.load();
      } catch {
        // ignore teardown errors
      }
      this.activeVideo.remove();
      this.activeVideo = null;
    }
    this.activeThumb = null;
    this.activeCard = null;
  }

  enter(
    card: HTMLElement,
    thumb: HTMLElement,
    item: AssetItem,
    opts: {
      mode: HoverMode;
      delayMs: number;
      unmuted: boolean;
      volumePct: number;
      resolveVideoProxy?: (item: AssetItem) => Promise<string | null>;
    }
  ): void {
    this.stop();
    if (opts.mode === "off") return;
    this.activeCard = card;
    this.activeThumb = thumb;
    this.mode = opts.mode;

    const img = thumb.querySelector("img.is-sprite") as HTMLImageElement | null;
    if (img) {
      this.activeSpriteImg = img;
      this.spriteFrames = parseInt(img.dataset.spriteFrames || "10", 10) || 10;
    }

    const bar = document.createElement("div");
    bar.className = "video-progress";
    const fill = document.createElement("div");
    fill.className = "video-progress-fill";
    bar.appendChild(fill);
    thumb.appendChild(bar);
    this.activeBar = bar;
    this.activeFill = fill;

    if (PLAYABLE_VIDEO_EXT.has(item.ext)) {
      this.hoverTimer = window.setTimeout(() => {
        this.hoverTimer = 0;
        if (this.activeThumb !== thumb) return;
        this.mountVideo(thumb, item, opts);
      }, Math.max(0, opts.delayMs));
    } else if (opts.resolveVideoProxy && (opts.mode === "loop" || !img)) {
      // Non-HTML5 video (.wmv, .avi, .flv, .mxf, .mts): sprite sheet already handles instant scrub;
      // in Loop mode (or when no sprite exists), lazily play a lightweight cached H.264 proxy.
      this.hoverTimer = window.setTimeout(() => {
        this.hoverTimer = 0;
        if (this.activeThumb !== thumb) return;
        opts.resolveVideoProxy!(item)
          .then((proxyPath) => {
            if (!proxyPath || this.activeThumb !== thumb) return;
            this.mountVideo(thumb, item, opts, proxyPath, true);
          })
          .catch(() => {});
      }, Math.max(90, opts.delayMs));
    }
  }

  scrub(thumb: HTMLElement, clientX: number): void {
    if (this.activeThumb !== thumb || this.mode !== "scrub") return;
    const rect = thumb.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));

    if (this.activeBar && this.activeFill) {
      this.activeBar.classList.add("active");
      this.activeFill.style.transform = `scaleX(${frac.toFixed(4)})`;
    }

    // Immediate zero-latency scrub on 10-frame Mister Horse sprite sheets
    if (this.activeSpriteImg && (!this.activeVideo || !this.activeVideo.classList.contains("ready"))) {
      const pct = getSpriteTranslatePercent(frac, this.spriteFrames);
      this.activeSpriteImg.style.transform = `translateY(${pct}%)`;
    }

    // Smooth seek on mounted <video>
    if (this.activeVideo && this.activeVideo.readyState >= 1 && isFinite(this.activeVideo.duration) && this.activeVideo.duration > 0) {
      this.activeVideo.classList.add("ready");
      this.pendingSeekFrac = frac;
      this.flushVideoSeek();
    }
  }

  private flushVideoSeek(): void {
    if (this.isSeeking || this.pendingSeekFrac < 0 || !this.activeVideo) return;
    const vid = this.activeVideo;
    if (!isFinite(vid.duration) || vid.duration <= 0) return;
    const target = Math.max(0, Math.min(vid.duration - 0.02, this.pendingSeekFrac * vid.duration));
    this.pendingSeekFrac = -1;
    this.isSeeking = true;
    try {
      vid.currentTime = target;
    } catch {
      this.isSeeking = false;
    }
  }

  private mountVideo(
    thumb: HTMLElement,
    item: AssetItem,
    opts: {
      mode: HoverMode;
      unmuted: boolean;
      volumePct: number;
      resolveVideoProxy?: (item: AssetItem) => Promise<string | null>;
    },
    sourcePathOverride?: string,
    isProxy = false
  ): void {
    const vid = document.createElement("video");
    vid.className = "hover-video";
    vid.src = toFileUrl(sourcePathOverride || item.path);
    vid.playsInline = true;
    // Never buffer entire multi-hundred-MB videos into RAM during hover
    vid.preload = opts.mode === "loop" && (isProxy || item.size <= 80 * 1024 * 1024) ? "auto" : "metadata";

    if (opts.mode === "loop") {
      vid.loop = true;
      vid.autoplay = true;
      vid.muted = !opts.unmuted;
      vid.volume = Math.max(0, Math.min(1, opts.volumePct / 100));
    } else {
      vid.loop = false;
      vid.autoplay = false;
      vid.muted = true;
    }

    vid.addEventListener("seeked", () => {
      this.isSeeking = false;
      if (this.activeVideo === vid && this.pendingSeekFrac >= 0) {
        this.flushVideoSeek();
      }
    });

    vid.addEventListener(
      "loadedmetadata",
      () => {
        if (this.activeVideo !== vid) return;
        if (isFinite(vid.duration) && vid.duration > 0) item.duration = vid.duration;
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          item.width = vid.videoWidth;
          item.height = vid.videoHeight;
        }
        if (this.mode === "scrub") {
          vid.classList.add("ready");
          if (this.pendingSeekFrac >= 0) {
            this.flushVideoSeek();
          }
        }
      },
      { once: true }
    );

    if (opts.mode === "loop") {
      vid.addEventListener(
        "playing",
        () => {
          if (this.activeVideo !== vid) return;
          vid.classList.add("ready");
          this.activeBar?.classList.add("active");
          this.tickLoopProgress();
        },
        { once: true }
      );
      vid.addEventListener(
        "loadeddata",
        () => {
          if (this.activeVideo !== vid) return;
          const p = vid.play();
          if (p && typeof p.catch === "function") p.catch(() => {});
        },
        { once: true }
      );
    }

    vid.addEventListener(
      "error",
      () => {
        if (this.activeVideo === vid) {
          vid.remove();
          this.activeVideo = null;
          // Fallback to cached ffmpeg proxy for codecs Chromium can't decode (e.g. ProRes .mov, HEVC .mkv)
          if (!isProxy && opts.resolveVideoProxy && this.activeThumb === thumb) {
            opts.resolveVideoProxy(item)
              .then((proxyPath) => {
                if (proxyPath && this.activeThumb === thumb) {
                  this.mountVideo(thumb, item, opts, proxyPath, true);
                }
              })
              .catch(() => {});
          }
        }
      },
      { once: true }
    );

    thumb.insertBefore(vid, this.activeBar);
    this.activeVideo = vid;

    if (opts.mode === "loop") {
      const p = vid.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  }

  private tickLoopProgress(): void {
    cancelAnimationFrame(this.rafId);
    if (!this.activeVideo || !this.activeFill) return;
    if (this.activeVideo.duration && isFinite(this.activeVideo.duration)) {
      const frac = Math.min(1, Math.max(0, this.activeVideo.currentTime / this.activeVideo.duration));
      this.activeFill.style.transform = `scaleX(${frac.toFixed(4)})`;
    }
    this.rafId = requestAnimationFrame(() => this.tickLoopProgress());
  }

  isActiveFor(card: HTMLElement): boolean {
    return this.activeCard === card;
  }
}

export function renderHighlightedName(el: HTMLElement, name: string, ranges: HighlightRange[]): void {
  el.textContent = "";
  if (!ranges || ranges.length === 0) {
    el.textContent = name;
    return;
  }
  let cursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i]!;
    const start = Math.max(cursor, Math.min(name.length, r.start));
    const end = Math.max(start, Math.min(name.length, r.end));
    if (start > cursor) {
      el.appendChild(document.createTextNode(name.slice(cursor, start)));
    }
    if (end > start) {
      const mark = document.createElement("mark");
      mark.className = "hl";
      mark.textContent = name.slice(start, end);
      el.appendChild(mark);
    }
    cursor = end;
  }
  if (cursor < name.length) {
    el.appendChild(document.createTextNode(name.slice(cursor)));
  }
}

function buildMetaText(item: AssetItem, showFolder: boolean): string {
  const parts: string[] = [item.ext.slice(1).toUpperCase()];
  if (typeof item.duration === "number" && item.duration > 0) {
    parts.push(formatDuration(item.duration));
  }
  if (item.kind === "video" && item.height && item.height > 0) {
    parts.push(item.height + "p");
  }
  if (showFolder) {
    parts.push(item.folderLabel);
  } else {
    parts.push(formatBytes(item.size));
  }
  return parts.join(" · ");
}

function populateThumbMedia(
  thumb: HTMLElement,
  item: AssetItem,
  ctx: CardContext
): void {
  // Remove previous visual child (keep play-head & duration pill if present)
  const existingCanvas = thumb.querySelector(".wave-canvas");
  const existingImg = thumb.querySelector("img");
  const existingFb = thumb.querySelector(".asset-thumb-fallback");
  if (existingCanvas) existingCanvas.remove();
  if (existingImg) existingImg.remove();
  if (existingFb) existingFb.remove();

  const insertRef = thumb.firstChild;

  if (item.kind === "audio") {
    const peaks = ctx.getPeaks(item);
    if (peaks && peaks.length > 0) {
      const canvas = document.createElement("canvas");
      canvas.className = "wave-canvas";
      thumb.insertBefore(canvas, insertRef);
      const prog = ctx.getPlayingProgress(item.key);
      requestAnimationFrame(() => {
        drawWaveformCanvas(canvas, peaks, {
          progress: prog,
          active: ctx.isSelected(item.key),
          compact: true
        });
      });
      return;
    }
  }

  const posterPath = item.poster || item.cachedThumb || "";
  if (posterPath) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    img.onload = () => {
      if (item.kind === "video" && isVerticalSpriteSheet(img.naturalWidth, img.naturalHeight)) {
        img.classList.add("is-sprite");
        img.dataset.spriteFrames = String(getSpriteFrameCount(img.naturalWidth, img.naturalHeight));
      } else if (item.kind === "image" && img.naturalWidth > 0 && img.naturalHeight > 0) {
        item.width = img.naturalWidth;
        item.height = img.naturalHeight;
      }
      img.classList.add("loaded");
    };
    img.onerror = () => {
      img.remove();
      const fb = document.createElement("div");
      fb.className = "asset-thumb-fallback";
      fb.innerHTML = svgKindFallback(item.kind);
      thumb.insertBefore(fb, thumb.firstChild);
    };
    img.src = toFileUrl(posterPath);
    thumb.insertBefore(img, insertRef);
  } else {
    const fb = document.createElement("div");
    fb.className = "asset-thumb-fallback";
    fb.innerHTML = svgKindFallback(item.kind);
    thumb.insertBefore(fb, insertRef);
  }
}

export function createAssetCard(
  match: SearchMatch,
  ctx: CardContext,
  hoverCtrl: HoverVideoController
): HTMLElement {
  const { item, nameRanges } = match;
  const card = document.createElement("div");
  card.className = "asset-card";
  card.dataset.key = item.key;
  card.setAttribute("role", "option");
  const selected = ctx.isSelected(item.key);
  card.setAttribute("aria-selected", selected ? "true" : "false");
  if (selected) card.classList.add("selected");
  if (ctx.isPlaying(item.key)) card.classList.add("playing");

  const thumb = document.createElement("div");
  thumb.className =
    "asset-thumb" +
    (item.kind === "audio" ? " is-audio" : item.kind === "video" ? " is-video" : " is-image");

  const playHead = document.createElement("div");
  playHead.className = "play-head";
  thumb.appendChild(playHead);

  if (typeof item.duration === "number" && item.duration > 0) {
    const durPill = document.createElement("span");
    durPill.className = "thumb-dur";
    durPill.textContent = formatDuration(item.duration);
    thumb.appendChild(durPill);
  }

  populateThumbMedia(thumb, item, ctx);

  // Interactive click/drag-to-scrub directly on audio card waveform
  if (item.kind === "audio") {
    let scrubbing = false;
    const triggerScrub = (clientX: number) => {
      const rect = thumb.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      ctx.onScrubAudio(item, frac);
    };
    thumb.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.stopPropagation();
      scrubbing = true;
      ctx.onSelect(item, e);
      triggerScrub(e.clientX);
      try {
        thumb.setPointerCapture(e.pointerId);
      } catch {
        // ignore in synthetic tests
      }
    });
    thumb.addEventListener("pointermove", (e) => {
      if (!scrubbing) return;
      triggerScrub(e.clientX);
    });
    const endScrub = () => {
      scrubbing = false;
    };
    thumb.addEventListener("pointerup", endScrub);
    thumb.addEventListener("pointercancel", endScrub);
  }

  const body = document.createElement("div");
  body.className = "asset-body";

  const nameEl = document.createElement("div");
  nameEl.className = "asset-name";
  nameEl.title = item.fileName;
  renderHighlightedName(nameEl, item.name, nameRanges);

  const metaEl = document.createElement("div");
  metaEl.className = "asset-meta";
  metaEl.textContent = buildMetaText(item, ctx.showFolderInMeta());

  body.appendChild(nameEl);
  body.appendChild(metaEl);

  const favActive = ctx.isFavorite(item.key);
  const favBtn = document.createElement("button");
  favBtn.className = "fav-btn" + (favActive ? " active" : "");
  favBtn.title = favActive ? "Unstar (F)" : "Star (F)";
  favBtn.setAttribute("aria-label", favActive ? "Unstar" : "Star");
  favBtn.innerHTML = svgStar(favActive, 12);
  favBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    ctx.onToggleFavorite(item.key);
  });

  card.appendChild(thumb);
  card.appendChild(body);
  card.appendChild(favBtn);

  card.addEventListener("click", (e) => {
    ctx.onSelect(item, e);
  });

  card.addEventListener("dblclick", (e) => {
    e.preventDefault();
    ctx.onSelect(item, e);
    ctx.onInsert(item);
  });

  card.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (!ctx.isSelected(item.key)) {
      ctx.onSelect(item, e);
    }
    ctx.onContextMenu(item, e.clientX, e.clientY);
  });

  // Hover audition / scrub
  let audioHoverTimer = 0;
  card.addEventListener("pointerenter", () => {
    const mode = ctx.getHoverMode();
    if (mode === "off") return;
    ctx.onHoverActivity(true);
    if (item.kind === "video") {
      hoverCtrl.enter(card, thumb, item, {
        mode,
        delayMs: ctx.getHoverDelayMs(),
        unmuted: ctx.getHoverVideoAudio(),
        volumePct: ctx.getVolume(),
        resolveVideoProxy: ctx.resolveVideoProxy
      });
    } else if (item.kind === "audio") {
      clearTimeout(audioHoverTimer);
      audioHoverTimer = window.setTimeout(() => {
        ctx.onHoverAudioStart(item);
      }, Math.max(40, ctx.getHoverDelayMs()));
    }
  });

  card.addEventListener("pointermove", (e) => {
    if (item.kind === "video") {
      hoverCtrl.scrub(thumb, e.clientX);
    }
  });

  card.addEventListener("pointerleave", () => {
    clearTimeout(audioHoverTimer);
    ctx.onHoverActivity(false);
    if (item.kind === "video" && hoverCtrl.isActiveFor(card)) {
      hoverCtrl.stop();
    } else if (item.kind === "audio") {
      ctx.onHoverAudioStop(item);
    }
  });

  return card;
}

export function updateAssetCard(
  card: HTMLElement,
  match: SearchMatch,
  ctx: CardContext
): void {
  const { item } = match;
  const selected = ctx.isSelected(item.key);
  const playing = ctx.isPlaying(item.key);
  const fav = ctx.isFavorite(item.key);

  card.classList.toggle("selected", selected);
  card.classList.toggle("playing", playing);
  card.setAttribute("aria-selected", selected ? "true" : "false");

  const favBtn = card.querySelector(".fav-btn");
  if (favBtn) {
    favBtn.classList.toggle("active", fav);
    favBtn.innerHTML = svgStar(fav, 12);
  }

  const metaEl = card.querySelector(".asset-meta");
  if (metaEl) {
    metaEl.textContent = buildMetaText(item, ctx.showFolderInMeta());
  }

  const thumb = card.querySelector(".asset-thumb") as HTMLElement | null;
  if (!thumb) return;

  // Update duration pill if newly discovered
  if (typeof item.duration === "number" && item.duration > 0) {
    let durPill = thumb.querySelector(".thumb-dur") as HTMLElement | null;
    if (!durPill) {
      durPill = document.createElement("span");
      durPill.className = "thumb-dur";
      thumb.appendChild(durPill);
    }
    durPill.textContent = formatDuration(item.duration);
  }

  // Upgrade waveform canvas or newly cached thumbnail without tearing down active hover video
  if (item.kind === "audio") {
    const peaks = ctx.getPeaks(item);
    if (peaks && peaks.length > 0) {
      let canvas = thumb.querySelector(".wave-canvas") as HTMLCanvasElement | null;
      if (!canvas) {
        populateThumbMedia(thumb, item, ctx);
      } else {
        drawWaveformCanvas(canvas, peaks, {
          progress: ctx.getPlayingProgress(item.key),
          active: selected,
          compact: true
        });
      }
    }
  } else if ((item.kind === "video" || item.kind === "image") && item.cachedThumb && !thumb.querySelector("img")) {
    populateThumbMedia(thumb, item, ctx);
  }
}

export function updateCardPlaybackVisual(
  card: HTMLElement,
  item: AssetItem,
  peaks: number[] | null,
  fraction: number,
  selected: boolean
): void {
  const thumb = card.querySelector(".asset-thumb") as HTMLElement | null;
  if (!thumb) return;
  const canvas = thumb.querySelector(".wave-canvas") as HTMLCanvasElement | null;
  if (canvas && peaks && peaks.length > 0) {
    drawWaveformCanvas(canvas, peaks, {
      progress: fraction,
      active: selected,
      compact: true
    });
    return;
  }
  const ph = thumb.querySelector(".play-head") as HTMLElement | null;
  if (ph) {
    if (fraction < 0) {
      ph.style.transform = "translateX(0)";
    } else {
      ph.style.transform = `translateX(${(thumb.clientWidth * fraction).toFixed(1)}px)`;
    }
  }
}
