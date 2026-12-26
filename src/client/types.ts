export type AssetKind = "audio" | "video" | "image";

export type ViewMode = "grid" | "hybrid" | "list";

export type SortMode = "name-asc" | "name-desc" | "size-desc" | "mtime-desc" | "duration-asc" | "duration-desc";

export type HoverMode = "scrub" | "loop" | "off";

export type InsertMode = "overwrite" | "ripple";

export type FrameScaleMode = "none" | "fit" | "fill";

export type BinMode = "mirror" | "flat";

export type BatchLayout = "sequential" | "stacked";

export type DurationBucket = "all" | "short" | "medium" | "long" | "xlong";

export interface AssetItem {
  key: string;
  path: string;
  name: string;
  fileName: string;
  ext: string;
  kind: AssetKind;
  rootIdx: number;
  rootName: string;
  dirRel: string;
  topSub: string;
  folderLabel: string;
  binParts: string[];
  size: number;
  mtime: number;
  poster: string;
  anim: string;
  searchHay: string;
  // Populated lazily from cache / metadata extraction
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  cachedThumb?: string;
  peaks?: number[];
}

export interface FolderNode {
  rootIdx: number;
  dirRel: string;
  name: string;
  directCount: number;
  totalCount: number;
  audio: number;
  video: number;
  image: number;
  children: FolderNode[];
}

export interface FolderMeta {
  root: string;
  name: string;
  count: number;
  missing: boolean;
  audio: number;
  video: number;
  image: number;
  tree?: FolderNode;
}

export interface Collection {
  id: string;
  name: string;
  items: string[]; // asset keys
}

export interface AppSettings {
  hoverMode: HoverMode;
  hoverDelayMs: number;
  hoverVideoAudio: boolean;
  autoGeneratePreviews: boolean;
  insertMode: InsertMode;
  useFreeTrack: boolean;
  frameScale: FrameScaleMode;
  binMode: BinMode;
  bakeAudioEffects: boolean;
  maxCacheMB: number;
}

export interface AppState {
  version: number;
  folders: string[];
  favorites: Record<string, boolean>;
  recent: string[];
  collections: Collection[];
  tags: Record<string, string[]>; // assetKey -> tag names
  expandedFolders: Record<string, boolean>;
  scope: string; // "folders" | "all" | "favorites" | "recent" | "dir:<idx>:<dirRel>" | "col:<id>" | "tag:<name>"
  includeNested: boolean;
  typeFilter: "all" | AssetKind;
  extFilter: string;
  durationFilter: DurationBucket;
  starredOnly: boolean;
  sort: SortMode;
  search: string;
  view: ViewMode;
  cardSize: number;
  volume: number; // 0..200
  pitch: number; // -12..12
  reverse: boolean;
  loopAudio: boolean;
  withAudio: boolean;
  batchLayout: BatchLayout;
  sidebarCollapsed: boolean;
  settings: AppSettings;
}

export interface TrimRange {
  key: string;
  inSec: number;
  outSec: number;
  duration: number;
}

export interface HighlightRange {
  start: number;
  end: number;
}

export interface SearchMatch {
  item: AssetItem;
  score: number;
  nameRanges: HighlightRange[];
}

export interface HostPingResult {
  ok: boolean;
  hasProject?: boolean;
  sequenceName?: string;
  sequenceWidth?: number;
  sequenceHeight?: number;
  videoTracks?: number;
  audioTracks?: number;
  version?: string;
  error?: string;
}

export interface HostActionResult {
  ok: boolean;
  action?: string;
  track?: string;
  name?: string;
  count?: number;
  failed?: number;
  tracks?: string;
  scaled?: boolean;
  baked?: boolean;
  volumeApplied?: boolean;
  error?: string;
}

export interface CacheStats {
  totalBytes: number;
  thumbBytes: number;
  waveformBytes: number;
  renderBytes: number;
  thumbCount: number;
  waveformCount: number;
  renderCount: number;
}
