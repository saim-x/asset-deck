import type { AppState, AssetItem, FolderMeta, FolderNode } from "../types";
import { escapeHtml } from "../core/platform";
import { svgChevronRight, svgFolder, svgLayers, svgTag } from "./icons";

export interface SidebarElements {
  folderTree: HTMLElement;
  collectionsList: HTMLElement;
  collectionsSection: HTMLElement;
  tagsList: HTMLElement;
  tagsSection: HTMLElement;
  countFolders: HTMLElement;
  countAll: HTMLElement;
  countFav: HTMLElement;
  countRecent: HTMLElement;
  telemetryTotal: HTMLElement;
  telemetryFolders: HTMLElement;
}

export interface SidebarCallbacks {
  onSelectScope: (scope: string) => void;
  onToggleExpand: (expandKey: string, isRootDefaultOpen: boolean) => void;
  onRemoveFolder: (rootIdx: number) => void;
  onDeleteCollection: (id: string) => void;
}

export function pluralize(count: number, singular: string, plural: string): string {
  return count.toLocaleString() + " " + (count === 1 ? singular : plural);
}

function renderTreeNode(
  node: FolderNode,
  state: AppState,
  isRoot: boolean,
  removeIdx: number,
  missing: boolean,
  cb: SidebarCallbacks
): HTMLElement {
  const scope = "dir:" + node.rootIdx + ":" + node.dirRel;
  const expandKey = node.rootIdx + ":" + node.dirRel;
  const hasChildren = node.children && node.children.length > 0;
  const isExpanded = isRoot
    ? state.expandedFolders[expandKey] !== false
    : Boolean(state.expandedFolders[expandKey]);

  const wrap = document.createElement("div");
  if (isRoot) wrap.className = "folder-group";

  const row = document.createElement("div");
  row.className = isRoot ? "folder-root-row tree-row" : "tree-row";

  const chev = document.createElement("button");
  chev.className = "tree-chevron" + (isExpanded ? " expanded" : "") + (hasChildren ? "" : " spacer");
  chev.innerHTML = svgChevronRight(10);
  if (hasChildren) {
    chev.title = isExpanded ? "Collapse" : "Expand";
    chev.setAttribute("aria-label", isExpanded ? "Collapse folder" : "Expand folder");
    chev.addEventListener("click", (e) => {
      e.stopPropagation();
      cb.onToggleExpand(expandKey, isRoot && state.expandedFolders[expandKey] === undefined);
    });
  }

  const btn = document.createElement("button");
  btn.className = "nav-item" + (state.scope === scope ? " active" : "");
  btn.dataset.scope = scope;
  btn.title = node.name;
  btn.innerHTML =
    `<span class="nav-left">${svgFolder(isRoot ? 13 : 12)}<span>${escapeHtml(node.name)}${missing ? " (missing)" : ""}</span></span>` +
    `<span class="nav-count">${node.totalCount.toLocaleString()}</span>`;
  btn.addEventListener("click", () => cb.onSelectScope(scope));

  row.appendChild(chev);
  row.appendChild(btn);

  if (isRoot) {
    const rmBtn = document.createElement("button");
    rmBtn.className = "folder-remove";
    rmBtn.title = "Remove folder from library";
    rmBtn.setAttribute("aria-label", "Remove " + node.name);
    rmBtn.textContent = "×";
    rmBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      cb.onRemoveFolder(removeIdx);
    });
    row.appendChild(rmBtn);
  }

  wrap.appendChild(row);

  if (hasChildren) {
    const childrenBox = document.createElement("div");
    childrenBox.className = "folder-children" + (isExpanded ? "" : " collapsed");
    for (let i = 0; i < node.children.length; i++) {
      childrenBox.appendChild(renderTreeNode(node.children[i]!, state, false, -1, false, cb));
    }
    wrap.appendChild(childrenBox);
  }

  return wrap;
}

export function renderSidebarView(
  els: SidebarElements,
  state: AppState,
  folderMeta: FolderMeta[],
  allItems: AssetItem[],
  itemByKey: Map<string, AssetItem>,
  cb: SidebarCallbacks
): void {
  let favCount = 0;
  for (const k of Object.keys(state.favorites)) {
    if (state.favorites[k] && itemByKey.has(k)) favCount++;
  }
  let recCount = 0;
  for (let i = 0; i < state.recent.length; i++) {
    if (itemByKey.has(state.recent[i]!)) recCount++;
  }

  els.countFolders.textContent = folderMeta.length.toLocaleString();
  els.countAll.textContent = allItems.length.toLocaleString();
  els.countFav.textContent = favCount.toLocaleString();
  els.countRecent.textContent = recCount.toLocaleString();
  els.telemetryTotal.textContent = pluralize(allItems.length, "item", "items");
  els.telemetryFolders.textContent = pluralize(state.folders.length, "folder", "folders");

  document.querySelectorAll<HTMLElement>(".sidebar .nav-item[data-scope]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.scope === state.scope);
  });

  // Folder roots tree
  const treeFrag = document.createDocumentFragment();
  folderMeta.forEach((fm, idx) => {
    if (!fm.tree) return;
    treeFrag.appendChild(renderTreeNode(fm.tree, state, true, idx, fm.missing, cb));
  });
  els.folderTree.innerHTML = "";
  els.folderTree.appendChild(treeFrag);

  // Collections list
  els.collectionsList.innerHTML = "";
  if (state.collections.length > 0) {
    const colFrag = document.createDocumentFragment();
    for (let i = 0; i < state.collections.length; i++) {
      const col = state.collections[i]!;
      const validCount = col.items.filter((k) => itemByKey.has(k)).length;
      const scope = "col:" + col.id;
      const row = document.createElement("div");
      row.className = "tree-row";

      const btn = document.createElement("button");
      btn.className = "nav-item" + (state.scope === scope ? " active" : "");
      btn.dataset.scope = scope;
      btn.title = col.name;
      btn.innerHTML =
        `<span class="nav-left">${svgLayers(13)}<span>${escapeHtml(col.name)}</span></span>` +
        `<span class="nav-count">${validCount.toLocaleString()}</span>`;
      btn.addEventListener("click", () => cb.onSelectScope(scope));

      const rmBtn = document.createElement("button");
      rmBtn.className = "folder-remove";
      rmBtn.title = "Delete collection";
      rmBtn.setAttribute("aria-label", "Delete " + col.name);
      rmBtn.textContent = "×";
      rmBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        cb.onDeleteCollection(col.id);
      });

      row.appendChild(btn);
      row.appendChild(rmBtn);
      colFrag.appendChild(row);
    }
    els.collectionsList.appendChild(colFrag);
  }

  // Tags section (only shown when user has tagged at least 1 asset)
  const tagCounts = new Map<string, number>();
  for (const [assetKey, list] of Object.entries(state.tags)) {
    if (!itemByKey.has(assetKey)) continue;
    for (let i = 0; i < list.length; i++) {
      const tag = list[i]!;
      tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    }
  }

  els.tagsList.innerHTML = "";
  if (tagCounts.size === 0) {
    els.tagsSection.hidden = true;
  } else {
    els.tagsSection.hidden = false;
    const sortedTags = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const tagFrag = document.createDocumentFragment();
    for (const [tag, count] of sortedTags) {
      const scope = "tag:" + tag;
      const btn = document.createElement("button");
      btn.className = "nav-item" + (state.scope === scope ? " active" : "");
      btn.dataset.scope = scope;
      btn.title = tag;
      btn.innerHTML =
        `<span class="nav-left">${svgTag(12)}<span>${escapeHtml(tag)}</span></span>` +
        `<span class="nav-count">${count.toLocaleString()}</span>`;
      btn.addEventListener("click", () => cb.onSelectScope(scope));
      tagFrag.appendChild(btn);
    }
    els.tagsList.appendChild(tagFrag);
  }
}
