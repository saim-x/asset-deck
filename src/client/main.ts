import type {
  AppSettings,
  AppState,
  AssetItem,
  DurationBucket,
  FolderMeta,
  FolderNode,
  HoverMode,
  SearchMatch,
  SortMode,
  TrimRange,
  ViewMode
} from "./types";
import {
  copyTextToClipboard,
  escapeHtml,
  getCepWindow,
  getNodeBridge,
  isMacPlatform,
  pickFolderNative,
  revealInFileManager
} from "./core/platform";
import {
  changeStorageDataDir,
  loadPersistedState,
  MAX_RECENT_ITEMS,
  resolveStoragePaths,
  savePersistedState,
  type StoragePaths
} from "./state/config";
import {
  buildFolderTrees,
  FolderWatcher,
  loadIndexCache,
  saveIndexCacheAsync,
  scanFoldersAsync
} from "./core/scanner";
import { matchAssetQuery, matchesDurationBucket, tokenizeQuery } from "./core/fuzzy";
import { MediaCacheManager } from "./core/mediaCache";
import { AudioEngine } from "./core/audioEngine";
import {
  importHostBatch,
  importHostOnly,
  insertHostAsset,
  insertHostBatch,
  pingHost,
  type InsertAssetRequest
} from "./core/hostBridge";
import { VirtualAssetList } from "./ui/virtualList";
import {
  createAssetCard,
  HoverVideoController,
  updateAssetCard,
  updateCardPlaybackVisual,
  type CardContext
} from "./ui/cardRenderer";
import { renderSidebarView } from "./ui/sidebar";
import { PreviewDock } from "./ui/dock";
import { CommandPalette, type PaletteEntry } from "./ui/commandPalette";
import { SettingsModal, type SettingsTab } from "./ui/settingsModal";
import { svgFolder } from "./ui/icons";

(function bootstrapAssetDeck() {
  const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
    document.getElementById(id) as T;

  const els = {
    appShell: $("appShell"),
    toggleSidebarBtn: $("toggleSidebarBtn"),
    sidebarScrim: $("sidebarScrim"),
    hostStatusPill: $("hostStatusPill"),
    hostStatusText: $("hostStatusText"),
    paletteBtn: $("paletteBtn"),
    paletteKbd: $("paletteKbd"),
    refreshBtn: $("refreshBtn"),
    settingsBtn: $("settingsBtn"),
    addFolderBtn: $("addFolderBtn"),
    sidebarAddFolderBtn: $("sidebarAddFolderBtn"),
    newCollectionBtn: $("newCollectionBtn"),
    collectionCreator: $("collectionCreator"),
    collectionInput: $<HTMLInputElement>("collectionInput"),
    collectionsSection: $("collectionsSection"),
    collectionsList: $("collectionsList"),
    tagsSection: $("tagsSection"),
    tagsList: $("tagsList"),
    folderTree: $("folderTree"),
    countFolders: $("countFolders"),
    countAll: $("countAll"),
    countFav: $("countFav"),
    countRecent: $("countRecent"),
    telemetryTotal: $("telemetryTotal"),
    telemetryFolders: $("telemetryFolders"),
    folderBackBtn: $("folderBackBtn"),
    searchInput: $<HTMLInputElement>("searchInput"),
    searchClear: $("searchClear"),
    typeTabs: $("typeTabs"),
    resultCount: $("resultCount"),
    crumbHomeBtn: $("crumbHomeBtn"),
    crumbTrail: $("crumbTrail"),
    extFilter: $<HTMLSelectElement>("extFilter"),
    durationFilter: $<HTMLSelectElement>("durationFilter"),
    starredFilterBtn: $("starredFilterBtn"),
    sortSelect: $<HTMLSelectElement>("sortSelect"),
    filterPopoverBtn: $("filterPopoverBtn"),
    filterPopover: $("filterPopover"),
    filterDot: $("filterDot"),
    hoverModeBtn: $("hoverModeBtn"),
    hoverAudioBtn: $("hoverAudioBtn"),
    nestedToggle: $("nestedToggle"),
    sizeSlider: $<HTMLInputElement>("sizeSlider"),
    viewModes: $("viewModes"),
    assetViewport: $("assetViewport"),
    subfolderSection: $("subfolderSection"),
    subfolderGrid: $("subfolderGrid"),
    virtualSpacer: $("virtualSpacer"),
    virtualWindow: $("virtualWindow"),
    onboardingState: $("onboardingState"),
    onboardingDropZone: $("onboardingDropZone"),
    onboardingAddBtn: $("onboardingAddBtn"),
    emptyState: $("emptyState"),
    emptyTitle: $("emptyTitle"),
    dropOverlay: $("dropOverlay"),
    ctxMenu: $("ctxMenu"),
    quickDialogOverlay: $("quickDialogOverlay"),
    quickDialogTitle: $("quickDialogTitle"),
    quickDialogClose: $("quickDialogClose"),
    quickDialogBody: $("quickDialogBody"),
    paletteOverlay: $("paletteOverlay"),
    paletteInput: $<HTMLInputElement>("paletteInput"),
    paletteList: $("paletteList"),
    settingsOverlay: $("settingsOverlay"),
    settingsBody: $("settingsBody"),
    settingsCloseBtn: $<HTMLButtonElement>("settingsCloseBtn"),
    toastStack: $("toastStack")
  };

  let storagePaths: StoragePaths | null = resolveStoragePaths();
  let state: AppState = loadPersistedState(storagePaths);
  const watcher = new FolderWatcher();
  const hoverCtrl = new HoverVideoController();

  let allItems: AssetItem[] = [];
  let itemByKey = new Map<string, AssetItem>();
  let folderMeta: FolderMeta[] = [];
  let nodeByScope = new Map<string, FolderNode>();
  let filteredMatches: SearchMatch[] = [];
  let lastIndexSig = "";
  let lastBgScanAt = 0;
  let activeScanAbort: { aborted: boolean } | null = null;
  const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

  let selectedKeys = new Set<string>();
  let primaryKey = "";
  let lastAnchorKey = "";
  let currentTrim: TrimRange | null = null;
  let lastAudioFraction = -1;
  let lastAudioCurrentSec = 0;
  let ctxTargetKey = "";
  let saveTimer = 0;

  // --- Toast helper (interruptible CSS transition) ---
  function toast(msg: string, kind?: "success" | "error"): void {
    const el = document.createElement("div");
    el.className = "toast" + (kind ? " " + kind : "");
    el.textContent = msg;
    els.toastStack.appendChild(el);
    requestAnimationFrame(() => el.classList.add("visible"));
    window.setTimeout(() => {
      el.classList.remove("visible");
      window.setTimeout(() => el.remove(), 200);
    }, 2500);
  }

  function scheduleSaveState(): void {
    if (!storagePaths) return;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      savePersistedState(storagePaths, state);
    }, 120);
  }

  // --- Media Cache Manager ---
  const mediaCache = new MediaCacheManager(storagePaths, (updatedItem) => {
    virtualList.refreshCard(updatedItem.key);
    if (updatedItem.key === primaryKey) {
      syncDock();
    }
  });

  // --- Audio Engine ---
  const audioEngine = new AudioEngine({
    onProgress: (info) => {
      if (!info) {
        const prevKey = primaryKey;
        lastAudioFraction = -1;
        dock.setProgress(-1);
        if (prevKey) {
          const card = virtualList.getMountedCard(prevKey);
          const item = itemByKey.get(prevKey);
          if (card && item) {
            updateCardPlaybackVisual(card, item, mediaCache.getPeaksSync(item), -1, selectedKeys.has(prevKey));
          }
        }
        return;
      }
      lastAudioFraction = info.fraction;
      lastAudioCurrentSec = info.currentSec;
      if (info.key === primaryKey) {
        dock.setProgress(info.fraction);
      }
      const card = virtualList.getMountedCard(info.key);
      const item = itemByKey.get(info.key);
      if (card && item) {
        updateCardPlaybackVisual(
          card,
          item,
          mediaCache.getPeaksSync(item),
          info.fraction,
          selectedKeys.has(info.key)
        );
      }
    },
    onStateChange: (playingKey) => {
      virtualList.refreshAllMounted();
      dock.setPlayingIcon(Boolean(playingKey && playingKey === primaryKey));
    },
    onDecoded: (item, peaks, duration) => {
      mediaCache.storePeaksForItem(item, peaks, duration);
      virtualList.refreshCard(item.key);
      if (item.key === primaryKey) syncDock();
    },
    resolveAudioProxy: (item) => mediaCache.getOrCreateAudioProxy(item)
  });

  // --- Card Context & Virtual List ---
  const cardCtx: CardContext = {
    isSelected: (key) => selectedKeys.has(key),
    isFavorite: (key) => Boolean(state.favorites[key]),
    isPlaying: (key) => audioEngine.getPlayingKey() === key,
    getPlayingProgress: (key) => (audioEngine.getPlayingKey() === key ? lastAudioFraction : -1),
    getPeaks: (item) => mediaCache.getPeaksSync(item),
    getHoverMode: () => state.settings.hoverMode,
    getHoverDelayMs: () => state.settings.hoverDelayMs,
    getHoverVideoAudio: () => state.settings.hoverVideoAudio,
    getVolume: () => state.volume,
    showFolderInMeta: () =>
      !state.scope.startsWith("dir:") || state.includeNested || state.search.trim().length > 0,
    onSelect: (item, e) => handleItemSelect(item.key, e),
    onInsert: (item) => {
      if (selectedKeys.size > 1 && selectedKeys.has(item.key)) {
        insertSelectedItems();
      } else {
        insertSingleAsset(item);
      }
    },
    onToggleFavorite: (key) => toggleFavorite(key),
    onContextMenu: (item, x, y) => openContextMenu(x, y, item.key),
    onHoverAudioStart: (item) => {
      playAudioItem(item, 0);
    },
    onHoverAudioStop: (item) => {
      if (audioEngine.getPlayingKey() === item.key && primaryKey !== item.key) {
        audioEngine.stop(true);
      }
    },
    onScrubAudio: (item, frac) => {
      const dur = item.duration || audioEngine.getActiveDuration() || 0;
      playAudioItem(item, dur > 0 ? dur * frac : 0);
    },
    onHoverActivity: (hovering) => {
      mediaCache.setPaused(hovering);
    },
    resolveVideoProxy: (item) => mediaCache.getOrCreateVideoProxy(item)
  };

  const virtualList = new VirtualAssetList(
    els.assetViewport,
    els.virtualSpacer,
    els.virtualWindow,
    {
      createCard: (match) => createAssetCard(match, cardCtx, hoverCtrl),
      updateCard: (el, match) => updateAssetCard(el, match, cardCtx),
      onVisibleChange: (visible) => {
        mediaCache.enqueueVisible(visible.map((v) => v.item));
      },
      onScrollActivity: (scrolling) => {
        mediaCache.setPaused(scrolling);
        if (scrolling) hoverCtrl.stop();
      }
    }
  );

  // --- Preview Dock ---
  const dock = new PreviewDock(
    {
      playBtn: $<HTMLButtonElement>("dockPlayBtn"),
      nameEl: $("dockName"),
      metaEl: $("dockMeta"),
      badgeEl: $("dockBadge"),
      scrubberEl: $("dockScrubber"),
      waveCanvas: $<HTMLCanvasElement>("dockWaveCanvas"),
      progressFill: $("dockProgressFill"),
      trimInHandle: $("trimInHandle"),
      trimOutHandle: $("trimOutHandle"),
      trimResetBtn: $<HTMLButtonElement>("trimResetBtn"),
      volSlider: $<HTMLInputElement>("volSlider"),
      volVal: $("volVal"),
      pitchSlider: $<HTMLInputElement>("pitchSlider"),
      pitchVal: $("pitchVal"),
      reverseBtn: $<HTMLButtonElement>("reverseBtn"),
      loopBtn: $<HTMLButtonElement>("loopBtn"),
      withAudioBtn: $<HTMLButtonElement>("withAudioBtn"),
      insertModeBtn: $<HTMLButtonElement>("insertModeBtn"),
      freeTrackBtn: $<HTMLButtonElement>("freeTrackBtn"),
      batchLayoutBtn: $<HTMLButtonElement>("batchLayoutBtn"),
      paramsResetBtn: $<HTMLButtonElement>("paramsResetBtn"),
      insertBtn: $<HTMLButtonElement>("insertBtn")
    },
    {
      onTogglePlay: () => togglePlaySelected(),
      onSeekFraction: (frac) => {
        const item = itemByKey.get(primaryKey);
        if (!item || item.kind !== "audio") return;
        const dur = item.duration || audioEngine.getActiveDuration() || 0;
        playAudioItem(item, dur > 0 ? dur * frac : 0);
      },
      onTrimChange: (trim) => {
        currentTrim = trim;
        syncDock();
        if (trim && primaryKey === trim.key) {
          const it = itemByKey.get(primaryKey);
          if (it && it.kind === "audio") playAudioItem(it, trim.inSec);
        }
      },
      onVolumeChange: (vol) => {
        state.volume = vol;
        audioEngine.setVolume(vol);
        scheduleSaveState();
      },
      onPitchChange: (pitch) => {
        state.pitch = pitch;
        audioEngine.setPitch(pitch);
        syncDock();
        scheduleSaveState();
      },
      onToggleReverse: () => {
        state.reverse = !state.reverse;
        syncDock();
        scheduleSaveState();
        const pk = audioEngine.getPlayingKey();
        if (pk) {
          const it = itemByKey.get(pk);
          if (it) playAudioItem(it, 0);
        }
      },
      onToggleLoop: () => {
        state.loopAudio = !state.loopAudio;
        syncDock();
        scheduleSaveState();
      },
      onToggleWithAudio: () => {
        state.withAudio = !state.withAudio;
        syncDock();
        scheduleSaveState();
      },
      onToggleInsertMode: () => {
        state.settings.insertMode = state.settings.insertMode === "overwrite" ? "ripple" : "overwrite";
        syncDock();
        settingsModal.refresh();
        scheduleSaveState();
      },
      onToggleFreeTrack: () => {
        state.settings.useFreeTrack = !state.settings.useFreeTrack;
        syncDock();
        settingsModal.refresh();
        scheduleSaveState();
      },
      onToggleBatchLayout: () => {
        state.batchLayout = state.batchLayout === "sequential" ? "stacked" : "sequential";
        syncDock();
        scheduleSaveState();
      },
      onResetParams: () => {
        state.volume = 100;
        state.pitch = 0;
        state.reverse = false;
        state.loopAudio = false;
        currentTrim = null;
        audioEngine.setVolume(100);
        audioEngine.setPitch(0);
        syncDock();
        scheduleSaveState();
      },
      onInsert: () => insertSelectedItems()
    }
  );

  // --- Settings Modal ---
  const settingsModal = new SettingsModal(
    els.settingsOverlay,
    els.settingsBody,
    document.querySelectorAll<HTMLButtonElement>("#settingsTabs .seg-btn"),
    els.settingsCloseBtn,
    {
      getSettings: () => state.settings,
      getDataDir: () => storagePaths?.dataDir || getCepWindow().__ASSET_DECK_MOCK__?.dataDir || "",
      getCacheStats: () => getCepWindow().__ASSET_DECK_MOCK__?.cacheStats || mediaCache.getStats(),
      onUpdateSettings: (patch: Partial<AppSettings>) => {
        state.settings = { ...state.settings, ...patch };
        mediaCache.updateConfig(storagePaths, {
          enabled: state.settings.autoGeneratePreviews,
          maxCacheMB: state.settings.maxCacheMB
        });
        applyUiState();
        syncDock();
        scheduleSaveState();
      },
      onChooseDataDir: async () => {
        const chosen = await pickFolderNative("Select storage and cache folder", storagePaths?.dataDir || "");
        if (!chosen) return;
        storagePaths = changeStorageDataDir(storagePaths, chosen, state);
        mediaCache.updateConfig(storagePaths, {
          enabled: state.settings.autoGeneratePreviews,
          maxCacheMB: state.settings.maxCacheMB
        });
        toast("Storage location updated", "success");
      },
      onClearCache: () => {
        mediaCache.clearAllCaches();
        for (let i = 0; i < allItems.length; i++) {
          delete allItems[i]!.peaks;
          delete allItems[i]!.cachedThumb;
        }
        virtualList.refreshAllMounted();
        syncDock();
        toast("Preview and render cache cleared", "success");
      }
    }
  );

  // --- Command Palette ---
  const palette = new CommandPalette(
    els.paletteOverlay,
    els.paletteInput,
    els.paletteList,
    buildPaletteEntries
  );

  function buildPaletteEntries(): PaletteEntry[] {
    const mod = isMacPlatform() ? "⌘" : "Ctrl";
    const entries: PaletteEntry[] = [
      {
        id: "act:add-folder",
        title: "Add folder to library",
        group: "Actions",
        run: () => addFolderViaDialog()
      },
      {
        id: "act:rescan",
        title: "Rescan all folders",
        group: "Actions",
        run: () => {
          startWatchers();
          scanAllFolders({ silent: false });
          refreshHostStatus();
          toast("Folders rescanned", "success");
        }
      },
      {
        id: "act:hover-mode",
        title: "Cycle hover preview mode",
        subtitle: "Current: " + state.settings.hoverMode,
        group: "Actions",
        run: () => cycleHoverMode()
      },
      {
        id: "act:hover-audio",
        title: state.settings.hoverVideoAudio ? "Mute hover video audio" : "Enable hover video audio",
        group: "Actions",
        shortcut: "M",
        run: () => toggleHoverVideoAudio()
      },
      {
        id: "act:insert-mode",
        title:
          state.settings.insertMode === "overwrite"
            ? "Switch insert mode to Ripple"
            : "Switch insert mode to Overwrite",
        group: "Actions",
        run: () => {
          state.settings.insertMode = state.settings.insertMode === "overwrite" ? "ripple" : "overwrite";
          syncDock();
          scheduleSaveState();
          toast("Insert mode: " + state.settings.insertMode);
        }
      },
      {
        id: "act:view-grid",
        title: "Switch view to Grid",
        group: "Actions",
        run: () => setViewMode("grid")
      },
      {
        id: "act:view-hybrid",
        title: "Switch view to Compact",
        group: "Actions",
        run: () => setViewMode("hybrid")
      },
      {
        id: "act:view-list",
        title: "Switch view to List",
        group: "Actions",
        run: () => setViewMode("list")
      },
      {
        id: "act:settings",
        title: "Open settings",
        group: "Actions",
        shortcut: `${mod}+,`,
        run: () => settingsModal.open("storage")
      },
      {
        id: "act:shortcuts",
        title: "View keyboard shortcuts",
        group: "Actions",
        shortcut: "?",
        run: () => settingsModal.open("shortcuts")
      },
      {
        id: "act:clear-cache",
        title: "Clear preview and render cache",
        group: "Actions",
        run: () => {
          mediaCache.clearAllCaches();
          toast("Preview cache cleared", "success");
        }
      }
    ];

    // Folders & Subfolders
    for (const [scope, node] of nodeByScope.entries()) {
      const rootName = folderMeta[node.rootIdx]?.name || "";
      entries.push({
        id: "dir:" + scope,
        title: node.name,
        subtitle: node.dirRel ? `${rootName} / ${node.dirRel}` : `${node.totalCount.toLocaleString()} items`,
        group: "Folders",
        run: () => setScope(scope)
      });
    }

    // Collections
    for (let i = 0; i < state.collections.length; i++) {
      const col = state.collections[i]!;
      entries.push({
        id: "col:" + col.id,
        title: col.name,
        subtitle: `${col.items.length.toLocaleString()} items`,
        group: "Collections",
        run: () => setScope("col:" + col.id)
      });
    }

    // Recent assets
    for (let i = 0; i < Math.min(14, state.recent.length); i++) {
      const it = itemByKey.get(state.recent[i]!);
      if (!it) continue;
      entries.push({
        id: "rec:" + it.key,
        title: it.name,
        subtitle: `${it.ext.slice(1).toUpperCase()} · ${it.folderLabel}`,
        group: "Recent",
        run: () => {
          setScope("all");
          selectSingle(it.key);
          const idx = filteredMatches.findIndex((m) => m.item.key === it.key);
          if (idx >= 0) virtualList.scrollToIndex(idx);
        }
      });
    }

    return entries;
  }

  // --- Data & Scanning ---
  function rebuildLookup(): void {
    itemByKey = new Map();
    for (let i = 0; i < allItems.length; i++) {
      itemByKey.set(allItems[i]!.key, allItems[i]!);
    }
  }

  function applyScannedData(
    items: AssetItem[],
    meta: FolderMeta[],
    signature: string,
    silent: boolean
  ): void {
    if (silent && signature === lastIndexSig) return;
    const prevScroll = silent ? els.assetViewport.scrollTop : 0;
    lastIndexSig = signature;
    allItems = items;
    folderMeta = meta;
    mediaCache.hydrateItems(allItems);
    rebuildLookup();
    nodeByScope = buildFolderTrees(folderMeta, allItems);
    saveIndexCacheAsync(storagePaths, state.folders, folderMeta, allItems);
    rebuildExtDropdown();
    renderSidebar();
    applyFilters(!silent);
    if (silent) {
      els.assetViewport.scrollTop = prevScroll;
    }
  }

  function scanAllFolders(opts?: { silent?: boolean }): void {
    const silent = Boolean(opts && opts.silent);
    const mock = getCepWindow().__ASSET_DECK_MOCK__;
    if (mock && typeof mock.scanFolders === "function") {
      const res = mock.scanFolders(state.folders);
      const items = res.items as AssetItem[];
      const meta = res.folderMeta as FolderMeta[];
      const sig = `${items.length}:${state.folders.length}:${items[0]?.key || ""}`;
      applyScannedData(items, meta, sig, silent);
      return;
    }
    const nb = getNodeBridge();
    if (!nb) {
      applyScannedData([], [], "0:0:0", false);
      return;
    }

    if (activeScanAbort) activeScanAbort.aborted = true;
    const signal = { aborted: false };
    activeScanAbort = signal;

    scanFoldersAsync(state.folders, { signal }, nb)
      .then((res) => {
        if (!res || signal.aborted) return;
        applyScannedData(res.items, res.folderMeta, res.signature, silent);
      })
      .catch(() => {
        // ignore transient filesystem errors
      });
  }

  function startWatchers(): void {
    watcher.start(state.folders, () => {
      lastBgScanAt = Date.now();
      scanAllFolders({ silent: true });
    });
  }

  function rebuildExtDropdown(): void {
    const exts = new Set<string>();
    for (let i = 0; i < allItems.length; i++) exts.add(allItems[i]!.ext);
    const sorted = Array.from(exts).sort();
    const cur = state.extFilter;
    els.extFilter.innerHTML = '<option value="all">Any</option>';
    for (let i = 0; i < sorted.length; i++) {
      const ext = sorted[i]!;
      const opt = document.createElement("option");
      opt.value = ext;
      opt.textContent = ext.toUpperCase().slice(1);
      els.extFilter.appendChild(opt);
    }
    if (cur !== "all" && exts.has(cur)) {
      els.extFilter.value = cur;
    } else {
      state.extFilter = "all";
      els.extFilter.value = "all";
    }
  }

  // --- Scope, Breadcrumbs & Sidebar ---
  function parseDirScope(scope: string): { rootIdx: number; dirRel: string } | null {
    if (!scope || !scope.startsWith("dir:")) return null;
    const rest = scope.slice(4);
    const sep = rest.indexOf(":");
    if (sep < 0) return null;
    return {
      rootIdx: parseInt(rest.slice(0, sep), 10),
      dirRel: rest.slice(sep + 1)
    };
  }

  function getParentScope(scope: string): string {
    const parsed = parseDirScope(scope);
    if (!parsed || !parsed.dirRel) return "folders";
    const slash = parsed.dirRel.lastIndexOf("/");
    return "dir:" + parsed.rootIdx + ":" + (slash >= 0 ? parsed.dirRel.slice(0, slash) : "");
  }

  function renderBreadcrumbs(): void {
    const scope = state.scope;
    const crumbs: { label: string; scope: string }[] = [];

    if (scope === "all") crumbs.push({ label: "All", scope: "all" });
    else if (scope === "favorites") crumbs.push({ label: "Starred", scope: "favorites" });
    else if (scope === "recent") crumbs.push({ label: "Recent", scope: "recent" });
    else if (scope.startsWith("col:")) {
      const col = state.collections.find((c) => "col:" + c.id === scope);
      if (col) crumbs.push({ label: col.name, scope });
    } else if (scope.startsWith("tag:")) {
      crumbs.push({ label: "#" + scope.slice(4), scope });
    } else {
      const parsed = parseDirScope(scope);
      if (parsed && folderMeta[parsed.rootIdx]) {
        crumbs.push({ label: folderMeta[parsed.rootIdx]!.name, scope: "dir:" + parsed.rootIdx + ":" });
        if (parsed.dirRel) {
          const parts = parsed.dirRel.split("/");
          let acc = "";
          for (let i = 0; i < parts.length; i++) {
            acc = acc ? acc + "/" + parts[i] : parts[i]!;
            crumbs.push({ label: parts[i]!, scope: "dir:" + parsed.rootIdx + ":" + acc });
          }
        }
      }
    }

    els.crumbHomeBtn.classList.toggle("active", crumbs.length === 0);
    els.crumbTrail.innerHTML = "";
    crumbs.forEach((c, idx) => {
      const sep = document.createElement("span");
      sep.className = "crumb-sep";
      sep.textContent = "›";
      els.crumbTrail.appendChild(sep);

      const btn = document.createElement("button");
      btn.className = "crumb-btn" + (idx === crumbs.length - 1 ? " active" : "");
      btn.textContent = c.label;
      btn.title = c.label;
      btn.addEventListener("click", () => setScope(c.scope));
      els.crumbTrail.appendChild(btn);
    });

    els.folderBackBtn.hidden = !scope.startsWith("dir:");
  }

  function renderSidebar(): void {
    renderSidebarView(
      {
        folderTree: els.folderTree,
        collectionsList: els.collectionsList,
        collectionsSection: els.collectionsSection,
        tagsList: els.tagsList,
        tagsSection: els.tagsSection,
        countFolders: els.countFolders,
        countAll: els.countAll,
        countFav: els.countFav,
        countRecent: els.countRecent,
        telemetryTotal: els.telemetryTotal,
        telemetryFolders: els.telemetryFolders
      },
      state,
      folderMeta,
      allItems,
      itemByKey,
      {
        onSelectScope: (scope) => setScope(scope),
        onToggleExpand: (expandKey, isRootDefaultOpen) => {
          if (isRootDefaultOpen) state.expandedFolders[expandKey] = false;
          else if (state.expandedFolders[expandKey]) delete state.expandedFolders[expandKey];
          else state.expandedFolders[expandKey] = true;
          scheduleSaveState();
          renderSidebar();
        },
        onRemoveFolder: (rootIdx) => removeFolder(rootIdx),
        onDeleteCollection: (id) => deleteCollection(id)
      }
    );
  }

  function setScope(scope: string): void {
    state.scope = scope;
    const parsed = parseDirScope(scope);
    if (parsed) {
      state.expandedFolders[parsed.rootIdx + ":"] = true;
      if (parsed.dirRel) {
        const parts = parsed.dirRel.split("/");
        let acc = "";
        for (let i = 0; i < parts.length - 1; i++) {
          acc = acc ? acc + "/" + parts[i] : parts[i]!;
          state.expandedFolders[parsed.rootIdx + ":" + acc] = true;
        }
      }
    }
    renderSidebar();
    renderBreadcrumbs();
    applyFilters(true);
    if (window.innerWidth <= 640) {
      els.appShell.classList.add("sidebar-collapsed");
    }
  }

  function renderFolderCards(nodes: FolderNode[], isRoots: boolean): void {
    if (!nodes || nodes.length === 0) {
      els.subfolderSection.hidden = true;
      els.subfolderGrid.innerHTML = "";
      return;
    }
    els.subfolderSection.hidden = false;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      const missing = isRoots && Boolean(folderMeta[node.rootIdx]?.missing);
      const card = document.createElement("button");
      card.type = "button";
      card.className = "folder-card" + (isRoots ? " is-root" : "") + (missing ? " is-missing" : "");
      card.title = isRoots && folderMeta[node.rootIdx] ? folderMeta[node.rootIdx]!.root : node.name;
      card.innerHTML =
        `<span class="folder-card-icon">${svgFolder(16)}</span>` +
        `<span class="folder-card-name">${escapeHtml(node.name)}</span>` +
        `<span class="folder-card-count">${missing ? "missing" : node.totalCount.toLocaleString()}</span>`;
      card.addEventListener("click", () => setScope("dir:" + node.rootIdx + ":" + node.dirRel));
      frag.appendChild(card);
    }
    els.subfolderGrid.innerHTML = "";
    els.subfolderGrid.appendChild(frag);
  }

  // --- Filtering, Ranked Fuzzy Search & Sorting ---
  function applyFilters(resetScroll = true): void {
    renderBreadcrumbs();
    hoverCtrl.stop();

    const hasFolders = state.folders.length > 0;
    const tokens = tokenizeQuery(state.search);
    const hasSearch = tokens.length > 0;
    const scope = state.scope;
    const typeF = state.typeFilter;
    const extF = state.extFilter;
    const durF = state.durationFilter;
    const starF = state.starredOnly;

    // First-run onboarding when zero folders are configured
    if (!hasFolders && allItems.length === 0) {
      renderFolderCards([], false);
      virtualList.setItems([], true);
      filteredMatches = [];
      els.onboardingState.hidden = false;
      els.emptyState.hidden = true;
      els.resultCount.textContent = "0";
      return;
    }
    els.onboardingState.hidden = true;

    // Folder browsing home (no active query or filters): clean root folder cards
    if (
      scope === "folders" &&
      !hasSearch &&
      typeF === "all" &&
      extF === "all" &&
      durF === "all" &&
      !starF
    ) {
      const roots = folderMeta.map((fm) => fm.tree).filter((n): n is FolderNode => Boolean(n));
      renderFolderCards(roots, true);
      filteredMatches = [];
      virtualList.setItems([], true);
      els.emptyState.hidden = roots.length > 0;
      if (roots.length === 0) els.emptyTitle.textContent = "No folders";
      els.resultCount.textContent = roots.length.toLocaleString();
      return;
    }

    const dirParsed = parseDirScope(scope);
    let shownSubfolders = false;
    if (dirParsed && !hasSearch) {
      const node = nodeByScope.get(scope);
      if (node && node.children.length > 0 && !state.includeNested) {
        renderFolderCards(node.children, false);
        shownSubfolders = true;
      } else {
        renderFolderCards([], false);
      }
    } else {
      renderFolderCards([], false);
    }

    // Build scope candidate list
    let base: AssetItem[];
    let colKeySet: Set<string> | null = null;
    let tagFilterName = "";

    if (scope === "recent") {
      base = [];
      for (let i = 0; i < state.recent.length; i++) {
        const it = itemByKey.get(state.recent[i]!);
        if (it) base.push(it);
      }
    } else if (scope.startsWith("col:")) {
      const col = state.collections.find((c) => "col:" + c.id === scope);
      colKeySet = new Set(col ? col.items : []);
      base = allItems;
    } else if (scope.startsWith("tag:")) {
      tagFilterName = scope.slice(4);
      base = allItems;
    } else {
      base = allItems;
    }

    const matches: SearchMatch[] = [];
    for (let i = 0; i < base.length; i++) {
      const it = base[i]!;
      if ((scope === "favorites" || starF) && !state.favorites[it.key]) continue;
      if (colKeySet && !colKeySet.has(it.key)) continue;
      if (tagFilterName) {
        const tList = state.tags[it.key];
        if (!tList || !tList.includes(tagFilterName)) continue;
      }
      if (dirParsed) {
        if (it.rootIdx !== dirParsed.rootIdx) continue;
        if (state.includeNested || hasSearch) {
          if (dirParsed.dirRel && it.dirRel !== dirParsed.dirRel && !it.dirRel.startsWith(dirParsed.dirRel + "/")) {
            continue;
          }
        } else if (it.dirRel !== dirParsed.dirRel) {
          continue;
        }
      }
      if (typeF !== "all" && it.kind !== typeF) continue;
      if (extF !== "all" && it.ext !== extF) continue;
      if (!matchesDurationBucket(it.duration, durF)) continue;

      if (hasSearch) {
        const m = matchAssetQuery(it, tokens, state.tags[it.key]);
        if (!m) continue;
        matches.push(m);
      } else {
        matches.push({ item: it, score: 0, nameRanges: [] });
      }
    }

    // Rank by fuzzy relevance when searching, otherwise respect Sort select
    if (hasSearch) {
      matches.sort((a, b) => b.score - a.score || NAME_COLLATOR.compare(a.item.name, b.item.name));
    } else if (scope !== "recent" || state.sort !== "name-asc") {
      const sort = state.sort;
      if (sort === "name-asc") matches.sort((a, b) => NAME_COLLATOR.compare(a.item.name, b.item.name));
      else if (sort === "name-desc") matches.sort((a, b) => NAME_COLLATOR.compare(b.item.name, a.item.name));
      else if (sort === "size-desc") matches.sort((a, b) => b.item.size - a.item.size);
      else if (sort === "mtime-desc") matches.sort((a, b) => b.item.mtime - a.item.mtime);
      else if (sort === "duration-asc") {
        matches.sort((a, b) => (a.item.duration ?? Number.MAX_SAFE_INTEGER) - (b.item.duration ?? Number.MAX_SAFE_INTEGER));
      } else if (sort === "duration-desc") {
        matches.sort((a, b) => (b.item.duration ?? -1) - (a.item.duration ?? -1));
      }
    }

    filteredMatches = matches;
    els.resultCount.textContent = matches.length.toLocaleString();
    virtualList.setItems(matches, resetScroll);

    if (matches.length === 0 && !shownSubfolders) {
      els.emptyState.hidden = false;
      els.emptyTitle.textContent =
        scope === "favorites"
          ? "No starred items"
          : scope === "recent"
            ? "No recent items"
            : scope.startsWith("col:")
              ? "Empty collection"
              : dirParsed
                ? "Empty folder"
                : "No results";
    } else {
      els.emptyState.hidden = true;
    }
  }

  // --- Selection & Multi-Select ---
  function selectSingle(key: string): void {
    selectedKeys.clear();
    if (key) {
      selectedKeys.add(key);
      primaryKey = key;
      lastAnchorKey = key;
    } else {
      primaryKey = "";
    }
    if (currentTrim && currentTrim.key !== primaryKey) {
      currentTrim = null;
    }
    virtualList.refreshAllMounted();
    syncDock();
  }

  function handleItemSelect(key: string, e?: MouseEvent): void {
    const isToggle = Boolean(e && (e.ctrlKey || e.metaKey));
    const isRange = Boolean(e && e.shiftKey);

    if (isRange && lastAnchorKey) {
      const aIdx = filteredMatches.findIndex((m) => m.item.key === lastAnchorKey);
      const bIdx = filteredMatches.findIndex((m) => m.item.key === key);
      if (aIdx >= 0 && bIdx >= 0) {
        const lo = Math.min(aIdx, bIdx);
        const hi = Math.max(aIdx, bIdx);
        if (!isToggle) selectedKeys.clear();
        for (let i = lo; i <= hi; i++) {
          selectedKeys.add(filteredMatches[i]!.item.key);
        }
        primaryKey = key;
        virtualList.refreshAllMounted();
        syncDock();
        return;
      }
    }

    if (isToggle) {
      if (selectedKeys.has(key)) {
        selectedKeys.delete(key);
        if (primaryKey === key) {
          primaryKey = Array.from(selectedKeys)[selectedKeys.size - 1] || "";
        }
      } else {
        selectedKeys.add(key);
        primaryKey = key;
        lastAnchorKey = key;
      }
      if (currentTrim && currentTrim.key !== primaryKey) currentTrim = null;
      virtualList.refreshAllMounted();
      syncDock();
      return;
    }

    selectSingle(key);
  }

  function syncDock(): void {
    const item = primaryKey ? itemByKey.get(primaryKey) || null : null;
    const peaks = item && item.kind === "audio" ? mediaCache.getPeaksSync(item) : null;
    const isPlaying = Boolean(item && audioEngine.getPlayingKey() === item.key);
    dock.syncState(state, item, selectedKeys.size, peaks, currentTrim, isPlaying);
  }

  // --- Audio Audition ---
  async function playAudioItem(item: AssetItem, startSec: number): Promise<void> {
    if (!item || item.kind !== "audio") return;
    try {
      await audioEngine.play(item, startSec, {
        volume: state.volume,
        pitch: state.pitch,
        reverse: state.reverse,
        loop: state.loopAudio,
        trim: currentTrim && currentTrim.key === item.key ? currentTrim : null
      });
    } catch (err) {
      toast("Audio preview failed: " + (err instanceof Error ? err.message : String(err)), "error");
    }
  }

  function togglePlaySelected(): void {
    const item = itemByKey.get(primaryKey);
    if (!item || item.kind !== "audio") return;
    if (audioEngine.getPlayingKey() === item.key) {
      audioEngine.stop(true);
    } else {
      const start = currentTrim && currentTrim.key === item.key ? currentTrim.inSec : 0;
      playAudioItem(item, start);
    }
  }

  // --- Premiere Pro Actions ---
  async function buildInsertRequest(item: AssetItem): Promise<InsertAssetRequest> {
    const hasTrim = Boolean(currentTrim && currentTrim.key === item.key && selectedKeys.size <= 1);
    let finalPath = item.path;
    let isRendered = false;

    if (
      item.kind === "audio" &&
      state.settings.bakeAudioEffects &&
      (state.pitch !== 0 || state.reverse || hasTrim)
    ) {
      try {
        const baked = await audioEngine.bakeProcessedWav(item, storagePaths, {
          pitch: state.pitch,
          reverse: state.reverse,
          volume: state.volume,
          trim: hasTrim ? currentTrim : null
        });
        if (baked) {
          finalPath = baked;
          isRendered = true;
        }
      } catch {
        // fallback cleanly to original file
      }
    }

    return {
      path: finalPath,
      kind: item.kind,
      binParts: item.binParts,
      binMode: state.settings.binMode,
      insertMode: state.settings.insertMode,
      useFreeTrack: state.settings.useFreeTrack,
      withAudio: state.withAudio,
      volume: isRendered ? 1.0 : state.volume / 100,
      frameScale: state.settings.frameScale,
      width: item.width,
      height: item.height,
      inSeconds: hasTrim && !isRendered ? currentTrim!.inSec : undefined,
      outSeconds: hasTrim && !isRendered ? currentTrim!.outSec : undefined,
      isRendered
    };
  }

  function pushRecent(keys: string[]): void {
    const set = new Set(keys);
    state.recent = keys.concat(state.recent.filter((k) => !set.has(k))).slice(0, MAX_RECENT_ITEMS);
    scheduleSaveState();
    renderSidebar();
  }

  async function insertSingleAsset(item: AssetItem): Promise<void> {
    const req = await buildInsertRequest(item);
    const res = await insertHostAsset(req);
    if (res.ok) {
      pushRecent([item.key]);
      const notes: string[] = [];
      if (res.baked) notes.push("baked WAV");
      if (res.scaled) notes.push("scaled");
      const suffix = notes.length > 0 ? ` (${notes.join(", ")})` : "";
      toast(`Inserted on ${res.track || "timeline"}${suffix}`, "success");
    } else {
      toast(res.error || "Could not insert clip", "error");
    }
  }

  async function insertSelectedItems(): Promise<void> {
    const items: AssetItem[] = [];
    for (const k of selectedKeys) {
      const it = itemByKey.get(k);
      if (it) items.push(it);
    }
    if (items.length === 0) return;
    if (items.length === 1) {
      await insertSingleAsset(items[0]!);
      return;
    }

    const reqs: InsertAssetRequest[] = [];
    for (let i = 0; i < items.length; i++) {
      reqs.push(await buildInsertRequest(items[i]!));
    }
    const res = await insertHostBatch(reqs, state.batchLayout);
    if (res.ok) {
      pushRecent(items.map((x) => x.key));
      toast(
        `Inserted ${res.count || items.length} items (${state.batchLayout})`,
        "success"
      );
    } else {
      toast(res.error || "Batch insert failed", "error");
    }
  }

  async function importTargetItems(keys: string[]): Promise<void> {
    const items = keys.map((k) => itemByKey.get(k)).filter((x): x is AssetItem => Boolean(x));
    if (items.length === 0) return;
    if (items.length === 1) {
      const it = items[0]!;
      const res = await importHostOnly({
        path: it.path,
        binParts: it.binParts,
        binMode: state.settings.binMode
      });
      if (res.ok) {
        pushRecent([it.key]);
        toast("Imported into Asset Deck bin", "success");
      } else {
        toast(res.error || "Import failed", "error");
      }
      return;
    }
    const res = await importHostBatch(
      items.map((it) => ({ path: it.path, binParts: it.binParts, binMode: state.settings.binMode })),
      state.settings.binMode
    );
    if (res.ok) {
      pushRecent(items.map((x) => x.key));
      toast(`Imported ${res.count || items.length} items into bin`, "success");
    } else {
      toast(res.error || "Batch import failed", "error");
    }
  }

  async function refreshHostStatus(): Promise<void> {
    const res = await pingHost();
    if (res && res.ok) {
      els.hostStatusPill.hidden = false;
      els.hostStatusText.textContent = res.sequenceName || "Connected";
    } else {
      els.hostStatusPill.hidden = true;
    }
  }

  // --- Folders, Favorites, Collections & Tags ---
  function addFolderPath(dirPath: string): boolean {
    const clean = dirPath.trim().replace(/[\\/]+$/, "");
    if (!clean) return false;
    const lower = clean.toLowerCase();
    if (state.folders.some((f) => f.toLowerCase() === lower)) {
      toast("Folder is already in your library");
      return false;
    }
    state.folders.push(clean);
    scheduleSaveState();
    startWatchers();
    scanAllFolders({ silent: false });
    const nb = getNodeBridge();
    const label = nb ? nb.path.basename(clean) || clean : clean.split(/[\\/]/).pop() || clean;
    toast("Added " + label, "success");
    return true;
  }

  async function addFolderViaDialog(): Promise<void> {
    const chosen = await pickFolderNative("Add asset folder to Asset Deck");
    if (chosen) addFolderPath(chosen);
  }

  function removeFolder(idx: number): void {
    const removed = state.folders.splice(idx, 1)[0];
    if (state.scope.startsWith("dir:")) state.scope = "folders";
    scheduleSaveState();
    startWatchers();
    scanAllFolders({ silent: false });
    const nb = getNodeBridge();
    const label = removed ? (nb ? nb.path.basename(removed) : removed) : "folder";
    toast("Removed " + label);
  }

  function toggleFavorite(key: string): void {
    if (state.favorites[key]) delete state.favorites[key];
    else state.favorites[key] = true;
    scheduleSaveState();
    renderSidebar();
    virtualList.refreshCard(key);
    if (state.scope === "favorites" || state.starredOnly) {
      applyFilters(false);
    }
  }

  function createCollection(name: string): void {
    const clean = name.trim();
    if (!clean) return;
    const id = "c_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    state.collections.push({ id, name: clean, items: [] });
    scheduleSaveState();
    renderSidebar();
    toast("Created collection " + clean, "success");
  }

  function deleteCollection(id: string): void {
    state.collections = state.collections.filter((c) => c.id !== id);
    if (state.scope === "col:" + id) state.scope = "folders";
    scheduleSaveState();
    renderSidebar();
    applyFilters(true);
  }

  function openCollectionDialog(targetKeys: string[]): void {
    els.quickDialogTitle.textContent = "Add to collection";
    els.quickDialogBody.innerHTML = "";

    const list = document.createElement("div");
    list.className = "quick-list";

    if (state.collections.length === 0) {
      const hint = document.createElement("div");
      hint.className = "setting-desc";
      hint.textContent = "Create your first collection below.";
      list.appendChild(hint);
    }

    for (let i = 0; i < state.collections.length; i++) {
      const col = state.collections[i]!;
      const allIn = targetKeys.every((k) => col.items.includes(k));
      const row = document.createElement("button");
      row.type = "button";
      row.className = "quick-check-row" + (allIn ? " active" : "");
      row.innerHTML = `<span>${escapeHtml(col.name)}</span><span>${allIn ? "Added" : "Add"}</span>`;
      row.addEventListener("click", () => {
        if (allIn) {
          col.items = col.items.filter((k) => !targetKeys.includes(k));
        } else {
          for (const k of targetKeys) {
            if (!col.items.includes(k)) col.items.push(k);
          }
        }
        scheduleSaveState();
        renderSidebar();
        openCollectionDialog(targetKeys);
      });
      list.appendChild(row);
    }

    const input = document.createElement("input");
    input.type = "text";
    input.className = "quick-input";
    input.placeholder = "New collection name, press Enter";
    input.maxLength = 48;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && input.value.trim()) {
        const clean = input.value.trim();
        const id = "c_" + Date.now().toString(36);
        state.collections.push({ id, name: clean, items: targetKeys.slice() });
        scheduleSaveState();
        renderSidebar();
        openCollectionDialog(targetKeys);
      }
    });

    list.appendChild(input);
    els.quickDialogBody.appendChild(list);
    els.quickDialogOverlay.hidden = false;
    input.focus();
  }

  function openTagsDialog(targetKeys: string[]): void {
    const firstKey = targetKeys[0]!;
    const existing = state.tags[firstKey] ? state.tags[firstKey]!.join(", ") : "";
    els.quickDialogTitle.textContent =
      targetKeys.length > 1 ? `Edit tags (${targetKeys.length} items)` : "Edit tags";
    els.quickDialogBody.innerHTML = "";

    const desc = document.createElement("div");
    desc.className = "setting-desc";
    desc.style.marginBottom = "8px";
    desc.textContent = "Comma-separated tags (e.g. riser, transition, punchy)";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "quick-input";
    input.value = existing;
    input.placeholder = "whoosh, impact, cinematic";

    const actions = document.createElement("div");
    actions.className = "quick-actions";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "toggle-btn";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => {
      els.quickDialogOverlay.hidden = true;
    });

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "primary-cta";
    saveBtn.textContent = "Save";

    const commitTags = () => {
      const parsed = input.value
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const unique = Array.from(new Set(parsed));
      for (const k of targetKeys) {
        if (unique.length > 0) state.tags[k] = unique.slice();
        else delete state.tags[k];
      }
      scheduleSaveState();
      renderSidebar();
      els.quickDialogOverlay.hidden = true;
      toast("Tags updated", "success");
    };

    saveBtn.addEventListener("click", commitTags);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commitTags();
      if (e.key === "Escape") els.quickDialogOverlay.hidden = true;
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(saveBtn);
    els.quickDialogBody.appendChild(desc);
    els.quickDialogBody.appendChild(input);
    els.quickDialogBody.appendChild(actions);
    els.quickDialogOverlay.hidden = false;
    input.focus();
    input.select();
  }

  // --- Context Menu ---
  function openContextMenu(x: number, y: number, key: string): void {
    ctxTargetKey = key;
    const menu = els.ctxMenu;
    const isMulti = selectedKeys.size > 1 && selectedKeys.has(key);
    const insertItemEl = menu.querySelector<HTMLElement>('[data-action="insert"]');
    const favItemEl = menu.querySelector<HTMLElement>('[data-action="fav"]');
    if (insertItemEl) {
      insertItemEl.textContent = isMulti ? `Insert ${selectedKeys.size} items` : "Insert at playhead";
    }
    if (favItemEl) {
      favItemEl.textContent = state.favorites[key] ? "Unstar" : "Star";
    }

    menu.hidden = false;
    const mw = menu.offsetWidth || 170;
    const mh = menu.offsetHeight || 220;
    const flipX = x + mw > window.innerWidth - 8;
    const flipY = y + mh > window.innerHeight - 8;
    menu.style.transformOrigin = `${flipY ? "bottom" : "top"} ${flipX ? "right" : "left"}`;
    menu.style.left = Math.max(8, Math.min(x, window.innerWidth - mw - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(y, window.innerHeight - mh - 8)) + "px";
  }

  function closeContextMenu(): void {
    els.ctxMenu.hidden = true;
    ctxTargetKey = "";
  }

  function closeFilterPopover(): void {
    els.filterPopover.hidden = true;
    els.filterPopoverBtn.classList.remove("active");
  }

  function toggleFilterPopover(): void {
    if (!els.filterPopover.hidden) {
      closeFilterPopover();
      return;
    }
    const rect = els.filterPopoverBtn.getBoundingClientRect();
    els.filterPopover.hidden = false;
    els.filterPopoverBtn.classList.add("active");
    const popW = els.filterPopover.offsetWidth || 224;
    const left = Math.max(8, Math.min(rect.right - popW, window.innerWidth - popW - 8));
    const top = Math.min(rect.bottom + 6, window.innerHeight - (els.filterPopover.offsetHeight || 220) - 8);
    els.filterPopover.style.left = left + "px";
    els.filterPopover.style.top = Math.max(8, top) + "px";
  }

  function updateFilterIndicator(): void {
    const hasFilter =
      state.extFilter !== "all" ||
      state.durationFilter !== "all" ||
      state.starredOnly ||
      state.includeNested;
    els.filterDot.hidden = !hasFilter;
  }

  // --- UI Helpers ---
  function setViewMode(view: ViewMode): void {
    state.view = view;
    applyUiState();
    scheduleSaveState();
  }

  function cycleHoverMode(): void {
    const order: HoverMode[] = ["scrub", "loop", "off"];
    const next = order[(order.indexOf(state.settings.hoverMode) + 1) % order.length]!;
    state.settings.hoverMode = next;
    applyUiState();
    settingsModal.refresh();
    scheduleSaveState();
  }

  function toggleHoverVideoAudio(): void {
    state.settings.hoverVideoAudio = !state.settings.hoverVideoAudio;
    applyUiState();
    settingsModal.refresh();
    scheduleSaveState();
  }

  function applyUiState(): void {
    document.documentElement.style.setProperty("--card-size", state.cardSize + "px");
    els.sizeSlider.value = String(state.cardSize);
    els.sizeSlider.hidden = state.view === "list";
    els.sortSelect.value = state.sort;
    els.durationFilter.value = state.durationFilter;
    els.starredFilterBtn.classList.toggle("active", state.starredOnly);
    els.starredFilterBtn.textContent = state.starredOnly ? "On" : "Off";
    els.nestedToggle.classList.toggle("active", state.includeNested);
    els.nestedToggle.textContent = state.includeNested ? "On" : "Off";

    const hm = state.settings.hoverMode;
    els.hoverModeBtn.textContent = hm === "scrub" ? "Scrub" : hm === "loop" ? "Loop" : "Off";
    els.hoverModeBtn.classList.toggle("active", hm !== "off");

    els.hoverAudioBtn.classList.toggle("active", state.settings.hoverVideoAudio);
    els.hoverAudioBtn.textContent = state.settings.hoverVideoAudio ? "On" : "Off";

    els.viewModes.querySelectorAll<HTMLElement>(".view-icon-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === state.view);
    });

    updateFilterIndicator();
    els.paletteKbd.textContent = isMacPlatform() ? "⌘K" : "Ctrl K";
    virtualList.setLayout(state.view, state.cardSize);
  }

  // --- Drag-and-Drop Folders from Explorer / Finder ---
  function bindDragAndDrop(): void {
    let dragDepth = 0;

    const hasFileDrag = (e: DragEvent): boolean =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files"));

    window.addEventListener("dragenter", (e) => {
      if (!hasFileDrag(e)) return;
      e.preventDefault();
      dragDepth++;
      els.dropOverlay.hidden = false;
      els.onboardingDropZone.classList.add("drag-over");
    });

    window.addEventListener("dragover", (e) => {
      if (!hasFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    });

    window.addEventListener("dragleave", () => {
      if (dragDepth <= 0) return;
      dragDepth--;
      if (dragDepth === 0) {
        els.dropOverlay.hidden = true;
        els.onboardingDropZone.classList.remove("drag-over");
      }
    });

    window.addEventListener("drop", (e) => {
      dragDepth = 0;
      els.dropOverlay.hidden = true;
      els.onboardingDropZone.classList.remove("drag-over");
      if (!e.dataTransfer || !e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
      e.preventDefault();

      const nb = getNodeBridge();
      const files = Array.from(e.dataTransfer.files);
      let addedCount = 0;

      for (let i = 0; i < files.length; i++) {
        const f = files[i] as File & { path?: string };
        const rawPath = f.path;
        if (!rawPath) continue;
        let folderCandidate = rawPath;
        if (nb) {
          try {
            const st = nb.fs.statSync(rawPath);
            if (!st.isDirectory()) {
              folderCandidate = nb.path.dirname(rawPath);
            }
          } catch {
            continue;
          }
        }
        if (addFolderPath(folderCandidate)) addedCount++;
      }

      if (addedCount === 0 && !nb) {
        toast("Drop folders inside Premiere Pro to link local paths");
      }
    });
  }

  // --- Event Binding ---
  function bindEvents(): void {
    els.toggleSidebarBtn.addEventListener("click", () => {
      els.appShell.classList.toggle("sidebar-collapsed");
      virtualList.setLayout(state.view, state.cardSize);
    });
    els.sidebarScrim.addEventListener("click", () => {
      els.appShell.classList.add("sidebar-collapsed");
    });

    els.paletteBtn.addEventListener("click", () => palette.open());
    els.settingsBtn.addEventListener("click", () => settingsModal.open("storage"));
    els.refreshBtn.addEventListener("click", () => {
      startWatchers();
      scanAllFolders({ silent: false });
      refreshHostStatus();
      toast("Rescanned", "success");
    });

    els.addFolderBtn.addEventListener("click", () => addFolderViaDialog());
    els.sidebarAddFolderBtn.addEventListener("click", () => addFolderViaDialog());
    els.onboardingAddBtn.addEventListener("click", () => addFolderViaDialog());

    // Inline collection creator
    els.newCollectionBtn.addEventListener("click", () => {
      els.collectionCreator.hidden = !els.collectionCreator.hidden;
      if (!els.collectionCreator.hidden) {
        els.collectionInput.value = "";
        els.collectionInput.focus();
      }
    });
    els.collectionInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        createCollection(els.collectionInput.value);
        els.collectionCreator.hidden = true;
      } else if (e.key === "Escape") {
        els.collectionCreator.hidden = true;
      }
    });
    els.collectionInput.addEventListener("blur", () => {
      els.collectionCreator.hidden = true;
    });

    document.querySelectorAll<HTMLElement>(".sidebar .nav-item[data-scope]").forEach((btn) => {
      btn.addEventListener("click", () => setScope(btn.dataset.scope || "folders"));
    });

    // Search input (12ms debounce -> sub-10ms fuzzy rank)
    let searchTimer = 0;
    els.searchInput.addEventListener("input", () => {
      const val = els.searchInput.value;
      els.searchClear.hidden = !val;
      clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        state.search = val;
        applyFilters(true);
      }, 12);
    });

    els.searchClear.addEventListener("click", () => {
      els.searchInput.value = "";
      els.searchClear.hidden = true;
      state.search = "";
      applyFilters(true);
      els.searchInput.focus();
    });

    els.typeTabs.querySelectorAll<HTMLElement>(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        els.typeTabs.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.typeFilter = (btn.dataset.type as AppState["typeFilter"]) || "all";
        applyFilters(true);
      });
    });

    els.filterPopoverBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFilterPopover();
    });

    els.extFilter.addEventListener("change", () => {
      state.extFilter = els.extFilter.value;
      updateFilterIndicator();
      applyFilters(true);
    });

    els.durationFilter.addEventListener("change", () => {
      state.durationFilter = els.durationFilter.value as DurationBucket;
      updateFilterIndicator();
      applyFilters(true);
    });

    els.starredFilterBtn.addEventListener("click", () => {
      state.starredOnly = !state.starredOnly;
      applyUiState();
      applyFilters(true);
    });

    els.sortSelect.addEventListener("change", () => {
      state.sort = els.sortSelect.value as SortMode;
      scheduleSaveState();
      applyFilters(true);
    });

    els.crumbHomeBtn.addEventListener("click", () => setScope("folders"));
    els.folderBackBtn.addEventListener("click", () => setScope(getParentScope(state.scope)));

    els.hoverModeBtn.addEventListener("click", () => cycleHoverMode());
    els.hoverAudioBtn.addEventListener("click", () => toggleHoverVideoAudio());

    els.nestedToggle.addEventListener("click", () => {
      state.includeNested = !state.includeNested;
      applyUiState();
      scheduleSaveState();
      applyFilters(true);
    });

    els.sizeSlider.addEventListener("input", () => {
      state.cardSize = parseInt(els.sizeSlider.value, 10);
      applyUiState();
      scheduleSaveState();
    });

    els.viewModes.querySelectorAll<HTMLElement>(".view-icon-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = btn.dataset.view as ViewMode;
        if (v) setViewMode(v);
      });
    });

    // Context menu actions
    els.ctxMenu.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>(".ctx-item");
      if (!btn || !ctxTargetKey) return;
      const action = btn.dataset.action;
      const keys =
        selectedKeys.size > 1 && selectedKeys.has(ctxTargetKey)
          ? Array.from(selectedKeys)
          : [ctxTargetKey];
      const primary = ctxTargetKey;
      closeContextMenu();

      if (action === "insert") {
        insertSelectedItems();
      } else if (action === "import") {
        importTargetItems(keys);
      } else if (action === "fav") {
        for (const k of keys) toggleFavorite(k);
      } else if (action === "collection") {
        openCollectionDialog(keys);
      } else if (action === "tag") {
        openTagsDialog(keys);
      } else if (action === "reveal") {
        const it = itemByKey.get(primary);
        if (it) revealInFileManager(it.path);
      } else if (action === "copy") {
        const it = itemByKey.get(primary);
        if (it) {
          copyTextToClipboard(it.path).then((ok) => {
            if (ok) toast("Path copied", "success");
          });
        }
      }
    });

    els.quickDialogClose.addEventListener("click", () => {
      els.quickDialogOverlay.hidden = true;
    });
    els.quickDialogOverlay.addEventListener("mousedown", (e) => {
      if (e.target === els.quickDialogOverlay) els.quickDialogOverlay.hidden = true;
    });

    document.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (!els.ctxMenu.hidden && !target.closest("#ctxMenu")) {
        closeContextMenu();
      }
      if (
        !els.filterPopover.hidden &&
        !target.closest("#filterPopover") &&
        !target.closest("#filterPopoverBtn")
      ) {
        closeFilterPopover();
      }
    });

    // Global Keyboard Shortcuts (zero animation on keyboard actions)
    document.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const activeTag = document.activeElement?.tagName;
      const inEditable = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";

      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        closeContextMenu();
        closeFilterPopover();
        settingsModal.close();
        palette.toggle();
        return;
      }

      if (mod && e.key === ",") {
        e.preventDefault();
        palette.close();
        if (settingsModal.opened()) settingsModal.close();
        else settingsModal.open("storage");
        return;
      }

      if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        palette.close();
        els.searchInput.focus();
        els.searchInput.select();
        return;
      }

      if (e.key === "Escape") {
        if (palette.opened()) {
          palette.close();
          return;
        }
        if (settingsModal.opened()) {
          settingsModal.close();
          return;
        }
        if (!els.quickDialogOverlay.hidden) {
          els.quickDialogOverlay.hidden = true;
          return;
        }
        if (!els.filterPopover.hidden) {
          closeFilterPopover();
          return;
        }
        closeContextMenu();
        if (document.activeElement === els.searchInput && els.searchInput.value) {
          els.searchInput.value = "";
          els.searchClear.hidden = true;
          state.search = "";
          applyFilters(true);
        } else if (inEditable && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        } else {
          audioEngine.stop(true);
        }
        return;
      }

      if (palette.opened() || settingsModal.opened() || !els.quickDialogOverlay.hidden) return;
      if (inEditable) return;

      if (mod && e.key.toLowerCase() === "a") {
        if (filteredMatches.length === 0) return;
        e.preventDefault();
        selectedKeys.clear();
        const limit = Math.min(filteredMatches.length, 200);
        for (let i = 0; i < limit; i++) {
          selectedKeys.add(filteredMatches[i]!.item.key);
        }
        primaryKey = filteredMatches[0]!.item.key;
        virtualList.refreshAllMounted();
        syncDock();
        return;
      }

      if (e.key === "/") {
        e.preventDefault();
        els.searchInput.focus();
      } else if (e.key === "?") {
        e.preventDefault();
        settingsModal.open("shortcuts");
      } else if (e.key === "Backspace" && state.scope.startsWith("dir:")) {
        e.preventDefault();
        setScope(getParentScope(state.scope));
      } else if (e.key.toLowerCase() === "b") {
        els.appShell.classList.toggle("sidebar-collapsed");
        virtualList.setLayout(state.view, state.cardSize);
      } else if (e.key.toLowerCase() === "m") {
        toggleHoverVideoAudio();
        toast(state.settings.hoverVideoAudio ? "Hover video audio on" : "Hover video audio muted");
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlaySelected();
      } else if (e.key === "Enter" && selectedKeys.size > 0) {
        e.preventDefault();
        insertSelectedItems();
      } else if (e.key.toLowerCase() === "f" && selectedKeys.size > 0) {
        for (const k of Array.from(selectedKeys)) toggleFavorite(k);
      } else if ((e.key === "[" || e.key === "]") && primaryKey) {
        const it = itemByKey.get(primaryKey);
        const dur = it?.duration || audioEngine.getActiveDuration() || 0;
        if (it && dur > 0.2) {
          const cur = audioEngine.getPlayingKey() === it.key ? lastAudioCurrentSec : 0;
          const prevIn = currentTrim && currentTrim.key === it.key ? currentTrim.inSec : 0;
          const prevOut = currentTrim && currentTrim.key === it.key ? currentTrim.outSec : dur;
          if (e.key === "[") {
            const nextIn = Math.max(0, Math.min(prevOut - 0.1, cur));
            currentTrim = { key: it.key, inSec: nextIn, outSec: prevOut, duration: dur };
          } else {
            const nextOut = Math.min(dur, Math.max(prevIn + 0.1, cur > prevIn ? cur : dur));
            currentTrim = { key: it.key, inSec: prevIn, outSec: nextOut, duration: dur };
          }
          syncDock();
        }
      } else if (e.key === "\\" && currentTrim) {
        currentTrim = null;
        syncDock();
      } else if (
        e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowRight" ||
        e.key === "ArrowLeft"
      ) {
        if (filteredMatches.length === 0) return;
        e.preventDefault();
        const cols = virtualList.getColumnCount();
        const idx = filteredMatches.findIndex((m) => m.item.key === primaryKey);
        let delta = 1;
        if (e.key === "ArrowLeft") delta = -1;
        else if (e.key === "ArrowRight") delta = 1;
        else if (e.key === "ArrowDown") delta = cols;
        else if (e.key === "ArrowUp") delta = -cols;

        const nextIdx =
          idx < 0 ? 0 : Math.max(0, Math.min(filteredMatches.length - 1, idx + delta));
        const nextItem = filteredMatches[nextIdx]!.item;
        selectSingle(nextItem.key);
        virtualList.scrollToIndex(nextIdx);
      }
    });

    bindDragAndDrop();
  }

  // --- Boot Sequence (3-layer instant cache -> silent diff -> OS watcher) ---
  function boot(): void {
    const bootT0 = performance.now();

    // Optional mock library initialization for headless browser QA harness
    const mock = getCepWindow().__ASSET_DECK_MOCK__;
    if (mock && Array.isArray(mock.folders)) {
      state.folders = mock.folders.slice();
    }

    mediaCache.updateConfig(storagePaths, {
      enabled: state.settings.autoGeneratePreviews,
      maxCacheMB: state.settings.maxCacheMB
    });

    applyUiState();
    bindEvents();

    if (window.innerWidth <= 640) {
      els.appShell.classList.add("sidebar-collapsed");
    }

    let wasNarrow = window.innerWidth <= 640;
    window.addEventListener("resize", () => {
      const isNarrow = window.innerWidth <= 640;
      if (isNarrow && !wasNarrow) {
        els.appShell.classList.add("sidebar-collapsed");
      } else if (!isNarrow && wasNarrow) {
        els.appShell.classList.remove("sidebar-collapsed");
      }
      wasNarrow = isNarrow;
    });

    // 1. Instant boot from disk cache (<80ms)
    const cached = !mock ? loadIndexCache(storagePaths, state.folders) : null;
    if (cached) {
      lastIndexSig = cached.signature;
      allItems = cached.items;
      folderMeta = cached.folderMeta;
      mediaCache.hydrateItems(allItems);
      rebuildLookup();
      nodeByScope = buildFolderTrees(folderMeta, allItems);
      rebuildExtDropdown();
      renderSidebar();
      applyFilters(true);

      // 2. Silent background diff sync
      window.setTimeout(() => {
        lastBgScanAt = Date.now();
        scanAllFolders({ silent: true });
      }, 150);
    } else {
      scanAllFolders({ silent: false });
    }

    syncDock();

    // 3. Live OS recursive filesystem watcher + throttled focus sync
    startWatchers();
    window.addEventListener("beforeunload", () => {
      watcher.stop();
      hoverCtrl.stop();
      mediaCache.flushMetaSync();
    });

    window.addEventListener("focus", () => {
      const now = Date.now();
      if (now - lastBgScanAt < 15000) return;
      lastBgScanAt = now;
      scanAllFolders({ silent: true });
    });

    refreshHostStatus();

    const bootMs = Math.round((performance.now() - bootT0) * 10) / 10;
    (window as unknown as { __ASSET_DECK_PERF__?: Record<string, unknown> }).__ASSET_DECK_PERF__ = {
      bootMs,
      getMountedCards: () => virtualList.getMountedCount(),
      getFilteredCount: () => filteredMatches.length,
      getAllCount: () => allItems.length,
      openSettings: (tab?: SettingsTab) => settingsModal.open(tab || "storage"),
      openPalette: () => palette.open(),
      setScope: (scope: string) => setScope(scope),
      setView: (view: ViewMode) => setViewMode(view),
      reloadFromMock: (folders: string[]) => {
        state.folders = folders.slice();
        state.scope = folders.length > 0 ? "all" : "folders";
        state.search = "";
        els.searchInput.value = "";
        els.searchClear.hidden = true;
        selectedKeys.clear();
        primaryKey = "";
        lastIndexSig = "";
        scanAllFolders({ silent: false });
        syncDock();
      }
    };
  }

  boot();
})();
