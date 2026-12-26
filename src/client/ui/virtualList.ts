import type { SearchMatch, ViewMode } from "../types";

export const MAX_SPACER_PX = 8_000_000;

export interface VirtualGridMetrics {
  cols: number;
  rowHeight: number;
  gap: number;
  stride: number;
  itemWidth: number;
}

export interface VirtualWindowRange {
  spacerHeight: number;
  virtualHeight: number;
  firstRow: number;
  lastRow: number;
  startIdx: number;
  endIdx: number;
  offsetY: number;
}

/**
 * Pure virtual-window projection supporting 100,000–1,000,000+ items cleanly.
 * Automatically compresses spacer height below Chromium's ~16.7M px DOM cap while
 * keeping smooth pixel-accurate row alignment from item 0 to the final item.
 */
export function computeVirtualWindow(
  count: number,
  metrics: VirtualGridMetrics,
  relScroll: number,
  viewH: number,
  overscan = 2
): VirtualWindowRange {
  if (count <= 0) {
    return {
      spacerHeight: 0,
      virtualHeight: 0,
      firstRow: 0,
      lastRow: -1,
      startIdx: 0,
      endIdx: 0,
      offsetY: 0
    };
  }

  const { cols, stride, gap } = metrics;
  const totalRows = Math.ceil(count / cols);
  const virtualHeight = totalRows * stride - gap;
  const safeViewH = Math.max(200, viewH || 540);
  const safeScroll = Math.max(0, relScroll);

  if (virtualHeight <= MAX_SPACER_PX) {
    const firstRow = Math.max(0, Math.floor(safeScroll / stride) - overscan);
    const lastRow = Math.min(totalRows - 1, Math.ceil((safeScroll + safeViewH) / stride) + overscan);
    return {
      spacerHeight: virtualHeight,
      virtualHeight,
      firstRow,
      lastRow,
      startIdx: firstRow * cols,
      endIdx: Math.min(count, (lastRow + 1) * cols),
      offsetY: firstRow * stride
    };
  }

  const spacerHeight = MAX_SPACER_PX;
  const maxScrollSpacer = Math.max(1, spacerHeight - safeViewH);
  const maxScrollVirtual = Math.max(1, virtualHeight - safeViewH);
  const ratio = Math.max(0, Math.min(1, safeScroll / maxScrollSpacer));
  const virtualScrollTop = ratio * maxScrollVirtual;

  const firstRow = Math.max(0, Math.floor(virtualScrollTop / stride) - overscan);
  const lastRow = Math.min(
    totalRows - 1,
    Math.ceil((virtualScrollTop + safeViewH) / stride) + overscan
  );
  const virtualWindowTop = firstRow * stride;
  const offsetY = Math.max(0, safeScroll - (virtualScrollTop - virtualWindowTop));

  return {
    spacerHeight,
    virtualHeight,
    firstRow,
    lastRow,
    startIdx: firstRow * cols,
    endIdx: Math.min(count, (lastRow + 1) * cols),
    offsetY
  };
}

export function computeVirtualMetrics(
  containerWidth: number,
  view: ViewMode,
  cardSize: number
): VirtualGridMetrics {
  const safeW = Math.max(240, containerWidth || 600);
  if (view === "list") {
    return {
      cols: 1,
      rowHeight: 44,
      gap: 0,
      stride: 44,
      itemWidth: safeW
    };
  }
  const gap = 8;
  if (view === "hybrid") {
    const minW = Math.max(220, cardSize);
    const cols = Math.max(1, Math.floor((safeW + gap) / (minW + gap)));
    const itemWidth = (safeW - gap * (cols - 1)) / cols;
    return {
      cols,
      rowHeight: 64,
      gap,
      stride: 64 + gap,
      itemWidth
    };
  }

  // Grid view: 16:9 thumbnail + 50px body
  const minW = Math.max(116, cardSize);
  const cols = Math.max(1, Math.floor((safeW + gap) / (minW + gap)));
  const itemWidth = (safeW - gap * (cols - 1)) / cols;
  const thumbH = Math.round((itemWidth * 9) / 16);
  const rowHeight = thumbH + 52;
  return {
    cols,
    rowHeight,
    gap,
    stride: rowHeight + gap,
    itemWidth
  };
}

export interface VirtualListCallbacks {
  createCard: (match: SearchMatch) => HTMLElement;
  updateCard?: (el: HTMLElement, match: SearchMatch) => void;
  onVisibleChange?: (visibleMatches: SearchMatch[]) => void;
  onScrollActivity?: (scrolling: boolean) => void;
}

/**
 * Genuine windowed virtual list/grid keeping mounted DOM nodes constant (~36-80 max)
 * across 50,000+ assets in Grid, Compact, and List modes.
 */
export class VirtualAssetList {
  private viewportEl: HTMLElement;
  private spacerEl: HTMLElement;
  private windowEl: HTMLElement;
  private callbacks: VirtualListCallbacks;

  private items: SearchMatch[] = [];
  private view: ViewMode = "hybrid";
  private cardSize = 164;
  private metrics: VirtualGridMetrics = computeVirtualMetrics(600, "hybrid", 164);

  private mounted = new Map<string, HTMLElement>();
  private lastStartIdx = -1;
  private lastEndIdx = -1;
  private lastCols = 0;
  private rafScheduled = false;
  private scrollIdleTimer = 0;
  private visibleNotifyTimer = 0;
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    viewportEl: HTMLElement,
    spacerEl: HTMLElement,
    windowEl: HTMLElement,
    callbacks: VirtualListCallbacks
  ) {
    this.viewportEl = viewportEl;
    this.spacerEl = spacerEl;
    this.windowEl = windowEl;
    this.callbacks = callbacks;

    this.viewportEl.addEventListener("scroll", this.handleScroll, { passive: true });

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.recalculate(false);
      });
      this.resizeObserver.observe(this.spacerEl);
    }
  }

  destroy(): void {
    this.viewportEl.removeEventListener("scroll", this.handleScroll);
    if (this.resizeObserver) this.resizeObserver.disconnect();
    if (this.scrollIdleTimer) clearTimeout(this.scrollIdleTimer);
    if (this.visibleNotifyTimer) clearTimeout(this.visibleNotifyTimer);
  }

  private handleScroll = (): void => {
    if (this.callbacks.onScrollActivity) {
      if (!this.scrollIdleTimer) this.callbacks.onScrollActivity(true);
      clearTimeout(this.scrollIdleTimer);
      this.scrollIdleTimer = window.setTimeout(() => {
        this.scrollIdleTimer = 0;
        this.callbacks.onScrollActivity?.(false);
      }, 140);
    }
    if (!this.rafScheduled) {
      this.rafScheduled = true;
      requestAnimationFrame(() => {
        this.rafScheduled = false;
        this.renderWindow(false);
      });
    }
  };

  setLayout(view: ViewMode, cardSize: number): void {
    const viewChanged = this.view !== view;
    this.view = view;
    this.cardSize = cardSize;
    this.windowEl.className = "asset-window view-" + view;
    this.recalculate(viewChanged);
  }

  setItems(items: SearchMatch[], resetScroll = true): void {
    this.items = items;
    if (resetScroll) {
      this.viewportEl.scrollTop = 0;
    }
    this.clearMounted();
    this.recalculate(true);
  }

  getColumnCount(): number {
    return this.metrics.cols;
  }

  getMountedCount(): number {
    return this.mounted.size;
  }

  getMountedCard(key: string): HTMLElement | undefined {
    return this.mounted.get(key);
  }

  refreshCard(key: string): void {
    const el = this.mounted.get(key);
    if (!el || !this.callbacks.updateCard) return;
    for (let i = Math.max(0, this.lastStartIdx); i < Math.min(this.items.length, this.lastEndIdx); i++) {
      const m = this.items[i]!;
      if (m.item.key === key) {
        this.callbacks.updateCard(el, m);
        break;
      }
    }
  }

  refreshAllMounted(): void {
    if (!this.callbacks.updateCard) return;
    for (let i = Math.max(0, this.lastStartIdx); i < Math.min(this.items.length, this.lastEndIdx); i++) {
      const m = this.items[i]!;
      const el = this.mounted.get(m.item.key);
      if (el) this.callbacks.updateCard(el, m);
    }
  }

  scrollToIndex(idx: number): void {
    if (idx < 0 || idx >= this.items.length) return;
    const totalRows = Math.ceil(this.items.length / this.metrics.cols);
    const virtualHeight = totalRows * this.metrics.stride - this.metrics.gap;
    const viewH = Math.max(200, this.viewportEl.clientHeight || 540);
    const row = Math.floor(idx / this.metrics.cols);

    if (virtualHeight > MAX_SPACER_PX) {
      const targetVirtualTop = row * this.metrics.stride;
      const maxScrollVirtual = Math.max(1, virtualHeight - viewH);
      const maxScrollSpacer = Math.max(1, MAX_SPACER_PX - viewH);
      const ratio = Math.max(0, Math.min(1, targetVirtualTop / maxScrollVirtual));
      this.viewportEl.scrollTop = Math.max(0, this.spacerEl.offsetTop + Math.round(ratio * maxScrollSpacer));
      this.renderWindow(false);
      return;
    }

    const itemTop = this.spacerEl.offsetTop + row * this.metrics.stride;
    const itemBottom = itemTop + this.metrics.rowHeight;
    const viewTop = this.viewportEl.scrollTop;
    const viewBottom = viewTop + this.viewportEl.clientHeight;

    if (itemTop < viewTop + 8) {
      this.viewportEl.scrollTop = Math.max(0, itemTop - 8);
    } else if (itemBottom > viewBottom - 8) {
      this.viewportEl.scrollTop = Math.max(0, itemBottom - this.viewportEl.clientHeight + 8);
    }
    this.renderWindow(false);
  }

  private clearMounted(): void {
    this.mounted.clear();
    this.windowEl.innerHTML = "";
    this.lastStartIdx = -1;
    this.lastEndIdx = -1;
  }

  private recalculate(forceRemount: boolean): void {
    const width = this.spacerEl.clientWidth || this.viewportEl.clientWidth - 24;
    this.metrics = computeVirtualMetrics(width, this.view, this.cardSize);

    const totalRows = this.items.length > 0 ? Math.ceil(this.items.length / this.metrics.cols) : 0;
    const virtualHeight = totalRows > 0 ? totalRows * this.metrics.stride - this.metrics.gap : 0;
    const spacerHeight = Math.min(virtualHeight, MAX_SPACER_PX);
    this.spacerEl.style.height = spacerHeight + "px";

    if (this.view === "list") {
      this.windowEl.style.gridTemplateColumns = "";
      this.windowEl.style.gridAutoRows = "";
    } else {
      this.windowEl.style.gridTemplateColumns = `repeat(${this.metrics.cols}, minmax(0, 1fr))`;
      this.windowEl.style.gridAutoRows = `${this.metrics.rowHeight}px`;
    }

    if (forceRemount) {
      this.clearMounted();
    }
    this.renderWindow(forceRemount || this.lastCols !== this.metrics.cols);
    this.lastCols = this.metrics.cols;
  }

  private renderWindow(force: boolean): void {
    const count = this.items.length;
    if (count === 0) {
      if (this.mounted.size > 0) this.clearMounted();
      this.windowEl.style.transform = "translate3d(0, 0, 0)";
      return;
    }

    const relScroll = Math.max(0, this.viewportEl.scrollTop - this.spacerEl.offsetTop);
    const viewH = Math.max(200, this.viewportEl.clientHeight || 540);
    const win = computeVirtualWindow(count, this.metrics, relScroll, viewH, 2);

    this.windowEl.style.transform = `translate3d(0, ${Math.round(win.offsetY)}px, 0)`;

    const startIdx = win.startIdx;
    const endIdx = win.endIdx;

    if (!force && startIdx === this.lastStartIdx && endIdx === this.lastEndIdx) {
      return;
    }

    const nextKeys = new Set<string>();
    for (let i = startIdx; i < endIdx; i++) {
      nextKeys.add(this.items[i]!.item.key);
    }

    // Evict cards that scrolled outside the window
    for (const [key, el] of this.mounted.entries()) {
      if (!nextKeys.has(key)) {
        el.remove();
        this.mounted.delete(key);
      }
    }

    // Mount or reorder visible window cleanly without recreating kept cards
    const frag = document.createDocumentFragment();
    const visibleMatches: SearchMatch[] = [];
    for (let i = startIdx; i < endIdx; i++) {
      const m = this.items[i]!;
      visibleMatches.push(m);
      let el = this.mounted.get(m.item.key);
      if (!el) {
        el = this.callbacks.createCard(m);
        this.mounted.set(m.item.key, el);
      }
      frag.appendChild(el);
    }
    this.windowEl.appendChild(frag);

    this.lastStartIdx = startIdx;
    this.lastEndIdx = endIdx;

    if (this.callbacks.onVisibleChange) {
      if (this.visibleNotifyTimer) clearTimeout(this.visibleNotifyTimer);
      this.visibleNotifyTimer = window.setTimeout(() => {
        this.visibleNotifyTimer = 0;
        this.callbacks.onVisibleChange?.(visibleMatches);
      }, 60);
    }
  }
}
