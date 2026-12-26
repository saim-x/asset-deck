import type { AppSettings, BinMode, CacheStats, FrameScaleMode, HoverMode, InsertMode } from "../types";
import { escapeHtml, formatBytes, getFreeDiskBytes, isMacPlatform } from "../core/platform";

export type SettingsTab = "storage" | "preview" | "timeline" | "shortcuts";

export interface SettingsModalCallbacks {
  getSettings: () => AppSettings;
  getDataDir: () => string;
  getCacheStats: () => CacheStats;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onChooseDataDir: () => Promise<void>;
  onClearCache: () => void;
}

export class SettingsModal {
  private overlayEl: HTMLElement;
  private bodyEl: HTMLElement;
  private tabButtons: NodeListOf<HTMLButtonElement>;
  private closeBtn: HTMLButtonElement;
  private cb: SettingsModalCallbacks;
  private activeTab: SettingsTab = "storage";
  private isOpen = false;

  constructor(
    overlayEl: HTMLElement,
    bodyEl: HTMLElement,
    tabButtons: NodeListOf<HTMLButtonElement>,
    closeBtn: HTMLButtonElement,
    cb: SettingsModalCallbacks
  ) {
    this.overlayEl = overlayEl;
    this.bodyEl = bodyEl;
    this.tabButtons = tabButtons;
    this.closeBtn = closeBtn;
    this.cb = cb;
    this.bindEvents();
  }

  open(tab: SettingsTab = "storage"): void {
    this.activeTab = tab;
    this.isOpen = true;
    this.overlayEl.hidden = false;
    this.syncTabs();
    this.render();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.overlayEl.hidden = true;
  }

  opened(): boolean {
    return this.isOpen;
  }

  refresh(): void {
    if (this.isOpen) this.render();
  }

  private bindEvents(): void {
    this.closeBtn.addEventListener("click", () => this.close());
    this.overlayEl.addEventListener("mousedown", (e) => {
      if (e.target === this.overlayEl) this.close();
    });
    this.tabButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = btn.dataset.tab as SettingsTab;
        if (t) {
          this.activeTab = t;
          this.syncTabs();
          this.render();
        }
      });
    });
  }

  private syncTabs(): void {
    this.tabButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === this.activeTab);
    });
  }

  private render(): void {
    const s = this.cb.getSettings();
    if (this.activeTab === "storage") {
      this.renderStorageTab(s);
    } else if (this.activeTab === "preview") {
      this.renderPreviewTab(s);
    } else if (this.activeTab === "timeline") {
      this.renderTimelineTab(s);
    } else {
      this.renderShortcutsTab();
    }
  }

  private renderStorageTab(s: AppSettings): void {
    const dataDir = this.cb.getDataDir() || "Browser session (in-memory)";
    const stats = this.cb.getCacheStats();
    const freeBytes = getFreeDiskBytes(dataDir);
    const freeText = freeBytes !== null ? formatBytes(freeBytes) + " free" : "Unavailable";

    const capOptions = [250, 500, 1024, 2048];
    const capButtons = capOptions
      .map((mb) => {
        const label = mb >= 1024 ? mb / 1024 + " GB" : mb + " MB";
        return `<button type="button" class="seg-btn${s.maxCacheMB === mb ? " active" : ""}" data-cap="${mb}">${label}</button>`;
      })
      .join("");

    this.bodyEl.innerHTML = `
      <div class="setting-group">
        <div class="setting-row setting-row-stack">
          <div class="setting-meta">
            <div class="setting-title">Storage and cache folder</div>
            <div class="setting-desc">Stores index cache, generated waveforms, video thumbnails, and baked audio renders</div>
          </div>
          <div class="path-box">
            <span class="path-value" title="${escapeHtml(dataDir)}">${escapeHtml(dataDir)}</span>
            <button type="button" class="toggle-btn" id="chooseDataDirBtn">Choose folder</button>
          </div>
        </div>

        <div class="setting-metrics">
          <div class="metric-cell">
            <span class="metric-label">Cache used</span>
            <span class="metric-value">${escapeHtml(formatBytes(stats.totalBytes))}</span>
            <span class="metric-sub">${stats.thumbCount.toLocaleString()} thumbs · ${stats.waveformCount.toLocaleString()} waveforms · ${stats.renderCount.toLocaleString()} renders</span>
          </div>
          <div class="metric-cell">
            <span class="metric-label">Drive available</span>
            <span class="metric-value">${escapeHtml(freeText)}</span>
            <span class="metric-sub">Extension files stay static</span>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Maximum cache size</div>
            <div class="setting-desc">Oldest cached previews evict automatically when exceeded</div>
          </div>
          <div class="segmented segmented-sm" id="cacheCapGroup">${capButtons}</div>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Preview and render cache</div>
            <div class="setting-desc">Clears cached thumbnails, waveforms, and baked WAV files without touching folders or stars</div>
          </div>
          <button type="button" class="toggle-btn danger-btn" id="clearCacheBtn">Clear cache</button>
        </div>
      </div>
    `;

    this.bodyEl.querySelector("#chooseDataDirBtn")?.addEventListener("click", async () => {
      await this.cb.onChooseDataDir();
      this.render();
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>("#cacheCapGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mb = parseInt(btn.dataset.cap || "500", 10);
        this.cb.onUpdateSettings({ maxCacheMB: mb });
        this.render();
      });
    });

    this.bodyEl.querySelector("#clearCacheBtn")?.addEventListener("click", () => {
      this.cb.onClearCache();
      this.render();
    });
  }

  private renderPreviewTab(s: AppSettings): void {
    const hoverModes: { val: HoverMode; label: string }[] = [
      { val: "scrub", label: "Scrub" },
      { val: "loop", label: "Loop" },
      { val: "off", label: "Off" }
    ];
    const delays = [0, 60, 150];

    this.bodyEl.innerHTML = `
      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Video hover preview</div>
            <div class="setting-desc">Scrub follows cursor X across duration; Loop plays continuously from start</div>
          </div>
          <div class="segmented segmented-sm" id="hoverModeGroup">
            ${hoverModes
              .map(
                (m) =>
                  `<button type="button" class="seg-btn${s.hoverMode === m.val ? " active" : ""}" data-val="${m.val}">${m.label}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Hover trigger delay</div>
            <div class="setting-desc">Short delay avoids decoding clips while sweeping across the grid</div>
          </div>
          <div class="segmented segmented-sm" id="hoverDelayGroup">
            ${delays
              .map(
                (ms) =>
                  `<button type="button" class="seg-btn${s.hoverDelayMs === ms ? " active" : ""}" data-ms="${ms}">${ms} ms</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Play video audio on hover</div>
            <div class="setting-desc">Unmute video loop previews at dock volume (shortcut M)</div>
          </div>
          <button type="button" class="toggle-btn${s.hoverVideoAudio ? " active" : ""}" id="hoverVideoAudioBtn">
            ${s.hoverVideoAudio ? "On" : "Off"}
          </button>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Background waveforms and thumbnails</div>
            <div class="setting-desc">Generates compact waveforms and thumbnails lazily for visible raw media</div>
          </div>
          <button type="button" class="toggle-btn${s.autoGeneratePreviews ? " active" : ""}" id="autoGenBtn">
            ${s.autoGeneratePreviews ? "On" : "Off"}
          </button>
        </div>
      </div>
    `;

    this.bodyEl.querySelectorAll<HTMLButtonElement>("#hoverModeGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.cb.onUpdateSettings({ hoverMode: btn.dataset.val as HoverMode });
        this.render();
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>("#hoverDelayGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.cb.onUpdateSettings({ hoverDelayMs: parseInt(btn.dataset.ms || "60", 10) });
        this.render();
      });
    });

    this.bodyEl.querySelector("#hoverVideoAudioBtn")?.addEventListener("click", () => {
      this.cb.onUpdateSettings({ hoverVideoAudio: !s.hoverVideoAudio });
      this.render();
    });

    this.bodyEl.querySelector("#autoGenBtn")?.addEventListener("click", () => {
      this.cb.onUpdateSettings({ autoGeneratePreviews: !s.autoGeneratePreviews });
      this.render();
    });
  }

  private renderTimelineTab(s: AppSettings): void {
    const insertModes: { val: InsertMode; label: string }[] = [
      { val: "overwrite", label: "Overwrite" },
      { val: "ripple", label: "Ripple" }
    ];
    const scaleModes: { val: FrameScaleMode; label: string }[] = [
      { val: "none", label: "Off" },
      { val: "fit", label: "Fit frame" },
      { val: "fill", label: "Fill frame" }
    ];
    const binModes: { val: BinMode; label: string }[] = [
      { val: "mirror", label: "Mirror folders" },
      { val: "flat", label: "Flat bin" }
    ];

    this.bodyEl.innerHTML = `
      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Default edit mode</div>
            <div class="setting-desc">Overwrite places clips cleanly at CTI; Ripple shifts downstream clips</div>
          </div>
          <div class="segmented segmented-sm" id="insertModeGroup">
            ${insertModes
              .map(
                (m) =>
                  `<button type="button" class="seg-btn${s.insertMode === m.val ? " active" : ""}" data-val="${m.val}">${m.label}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Track selection</div>
            <div class="setting-desc">Safe picks the first unlocked free track; Targeted always uses the targeted track</div>
          </div>
          <div class="segmented segmented-sm" id="trackModeGroup">
            <button type="button" class="seg-btn${s.useFreeTrack ? " active" : ""}" data-free="1">Safe free</button>
            <button type="button" class="seg-btn${!s.useFreeTrack ? " active" : ""}" data-free="0">Targeted</button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Auto frame scaling</div>
            <div class="setting-desc">Adjusts Motion Scale automatically for mixed-resolution video and image inserts</div>
          </div>
          <div class="segmented segmented-sm" id="scaleModeGroup">
            ${scaleModes
              .map(
                (m) =>
                  `<button type="button" class="seg-btn${s.frameScale === m.val ? " active" : ""}" data-val="${m.val}">${m.label}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Premiere Pro bin layout</div>
            <div class="setting-desc">Mirror reproduces your disk folder tree inside the Asset Deck bin</div>
          </div>
          <div class="segmented segmented-sm" id="binModeGroup">
            ${binModes
              .map(
                (m) =>
                  `<button type="button" class="seg-btn${s.binMode === m.val ? " active" : ""}" data-val="${m.val}">${m.label}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-meta">
            <div class="setting-title">Bake pitch, reverse, and trim to WAV</div>
            <div class="setting-desc">Renders modified audio losslessly before inserting so the timeline matches preview</div>
          </div>
          <button type="button" class="toggle-btn${s.bakeAudioEffects ? " active" : ""}" id="bakeAudioBtn">
            ${s.bakeAudioEffects ? "On" : "Off"}
          </button>
        </div>
      </div>
    `;

    this.bodyEl.querySelectorAll<HTMLButtonElement>("#insertModeGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.cb.onUpdateSettings({ insertMode: btn.dataset.val as InsertMode });
        this.render();
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>("#trackModeGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.cb.onUpdateSettings({ useFreeTrack: btn.dataset.free === "1" });
        this.render();
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>("#scaleModeGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.cb.onUpdateSettings({ frameScale: btn.dataset.val as FrameScaleMode });
        this.render();
      });
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>("#binModeGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.cb.onUpdateSettings({ binMode: btn.dataset.val as BinMode });
        this.render();
      });
    });

    this.bodyEl.querySelector("#bakeAudioBtn")?.addEventListener("click", () => {
      this.cb.onUpdateSettings({ bakeAudioEffects: !s.bakeAudioEffects });
      this.render();
    });
  }

  private renderShortcutsTab(): void {
    const mod = isMacPlatform() ? "⌘" : "Ctrl";
    const rows: [string, string][] = [
      [`${mod}+K`, "Command palette"],
      ["/", "Focus search"],
      ["Space", "Play or pause selected audio"],
      ["Enter", "Insert selected item(s) at playhead"],
      ["[ / ]", "Set trim In / Out at current playhead"],
      ["\\", "Clear In / Out trim range"],
      ["M", "Toggle hover video audio"],
      ["F", "Star or unstar selection"],
      ["B", "Toggle sidebar"],
      ["Backspace", "Go to parent folder"],
      [`${mod}+Click`, "Toggle item in multi-selection"],
      ["Shift+Click", "Select range of items"],
      ["Arrow keys", "Navigate assets"],
      [`${mod}+,`, "Open settings"],
      ["?", "Open keyboard shortcuts"],
      ["Esc", "Stop audio, clear search, or close modal"]
    ];

    this.bodyEl.innerHTML = `
      <div class="shortcuts-grid">
        ${rows
          .map(
            ([key, desc]) =>
              `<div class="shortcut-row"><span class="shortcut-desc">${escapeHtml(desc)}</span><kbd class="kbd">${escapeHtml(key)}</kbd></div>`
          )
          .join("")}
      </div>
    `;
  }
}
