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
    const dataDir = this.cb.getDataDir() || "In-memory session";
    const stats = this.cb.getCacheStats();
    const freeBytes = getFreeDiskBytes(dataDir);
    const freeText = freeBytes !== null ? formatBytes(freeBytes) : "—";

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
          <div class="setting-title">Storage folder</div>
          <div class="path-box">
            <span class="path-value" title="${escapeHtml(dataDir)}">${escapeHtml(dataDir)}</span>
            <button type="button" class="ghost-toggle" id="chooseDataDirBtn">Choose</button>
          </div>
        </div>

        <div class="setting-metrics-flat">
          <div class="metric-flat">
            <span class="metric-label">Cache used</span>
            <span class="metric-value">${escapeHtml(formatBytes(stats.totalBytes))}</span>
            <span class="metric-sub">${stats.thumbCount.toLocaleString()} thumbs · ${stats.waveformCount.toLocaleString()} waveforms · ${stats.renderCount.toLocaleString()} renders</span>
          </div>
          <div class="metric-flat">
            <span class="metric-label">Drive free</span>
            <span class="metric-value">${escapeHtml(freeText)}</span>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-title">Cache limit</div>
          <div class="segmented segmented-sm" id="cacheCapGroup">${capButtons}</div>
        </div>

        <div class="setting-row">
          <div class="setting-title">Preview and render cache</div>
          <button type="button" class="ghost-toggle danger-btn" id="clearCacheBtn">Clear</button>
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
          <div class="setting-title">Video hover</div>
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
          <div class="setting-title">Hover delay</div>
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
          <div class="setting-title">Hover video audio</div>
          <button type="button" class="ghost-toggle${s.hoverVideoAudio ? " active" : ""}" id="hoverVideoAudioBtn">
            ${s.hoverVideoAudio ? "On" : "Off"}
          </button>
        </div>

        <div class="setting-row">
          <div class="setting-title">Background waveforms and thumbnails</div>
          <button type="button" class="ghost-toggle${s.autoGeneratePreviews ? " active" : ""}" id="autoGenBtn">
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
      { val: "fit", label: "Fit" },
      { val: "fill", label: "Fill" }
    ];
    const binModes: { val: BinMode; label: string }[] = [
      { val: "mirror", label: "Mirror" },
      { val: "flat", label: "Flat" }
    ];

    this.bodyEl.innerHTML = `
      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-title">Insert mode</div>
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
          <div class="setting-title">Track placement</div>
          <div class="segmented segmented-sm" id="trackModeGroup">
            <button type="button" class="seg-btn${s.useFreeTrack ? " active" : ""}" data-free="1">Safe free</button>
            <button type="button" class="seg-btn${!s.useFreeTrack ? " active" : ""}" data-free="0">Targeted</button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-title">Auto frame scale</div>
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
          <div class="setting-title">Project bin layout</div>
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
          <div class="setting-title">Bake pitch, reverse, and trim (WAV)</div>
          <button type="button" class="ghost-toggle${s.bakeAudioEffects ? " active" : ""}" id="bakeAudioBtn">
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
      ["/", "Search"],
      ["Space", "Play or pause"],
      ["Enter", "Insert at playhead"],
      ["[ / ]", "Set trim In / Out"],
      ["\\", "Clear trim"],
      ["M", "Hover video audio"],
      ["F", "Star selection"],
      ["B", "Toggle sidebar"],
      ["Backspace", "Parent folder"],
      [`${mod}+Click`, "Multi-select toggle"],
      ["Shift+Click", "Multi-select range"],
      ["Arrows", "Navigate assets"],
      [`${mod}+,`, "Settings"],
      ["?", "Shortcuts"],
      ["Esc", "Stop or close"]
    ];

    this.bodyEl.innerHTML = `
      <div class="shortcuts-list">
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
