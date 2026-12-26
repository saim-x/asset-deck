import { escapeHtml } from "../core/platform";
import { scoreTokenAgainstName, tokenizeQuery } from "../core/fuzzy";

export interface PaletteEntry {
  id: string;
  title: string;
  subtitle?: string;
  group: "Actions" | "Folders" | "Collections" | "Recent";
  shortcut?: string;
  run: () => void;
}

export class CommandPalette {
  private overlayEl: HTMLElement;
  private inputEl: HTMLInputElement;
  private listEl: HTMLElement;
  private getEntries: () => PaletteEntry[];
  private filtered: PaletteEntry[] = [];
  private activeIdx = 0;
  private isOpen = false;
  private prevFocus: HTMLElement | null = null;

  constructor(
    overlayEl: HTMLElement,
    inputEl: HTMLInputElement,
    listEl: HTMLElement,
    getEntries: () => PaletteEntry[]
  ) {
    this.overlayEl = overlayEl;
    this.inputEl = inputEl;
    this.listEl = listEl;
    this.getEntries = getEntries;
    this.bindEvents();
  }

  open(): void {
    if (this.isOpen) return;
    this.prevFocus = document.activeElement as HTMLElement | null;
    this.isOpen = true;
    this.overlayEl.hidden = false;
    this.inputEl.value = "";
    this.activeIdx = 0;
    this.refresh("");
    this.inputEl.focus();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.overlayEl.hidden = true;
    if (this.prevFocus && typeof this.prevFocus.focus === "function") {
      this.prevFocus.focus();
    }
    this.prevFocus = null;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  opened(): boolean {
    return this.isOpen;
  }

  private bindEvents(): void {
    this.overlayEl.addEventListener("mousedown", (e) => {
      if (e.target === this.overlayEl) this.close();
    });

    this.inputEl.addEventListener("input", () => {
      this.activeIdx = 0;
      this.refresh(this.inputEl.value);
    });

    this.inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this.close();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (this.filtered.length > 0) {
          this.activeIdx = (this.activeIdx + 1) % this.filtered.length;
          this.updateActiveRow();
        }
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (this.filtered.length > 0) {
          this.activeIdx = (this.activeIdx - 1 + this.filtered.length) % this.filtered.length;
          this.updateActiveRow();
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const chosen = this.filtered[this.activeIdx];
        if (chosen) {
          this.close();
          chosen.run();
        }
      }
    });
  }

  private refresh(query: string): void {
    const entries = this.getEntries();
    const tokens = tokenizeQuery(query);

    if (tokens.length === 0) {
      this.filtered = entries.slice(0, 32);
    } else {
      const scored: { entry: PaletteEntry; score: number }[] = [];
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        const titleLower = entry.title.toLowerCase();
        const subLower = (entry.subtitle || "").toLowerCase();
        let sum = 0;
        let ok = true;
        for (let t = 0; t < tokens.length; t++) {
          const tok = tokens[t]!;
          const res = scoreTokenAgainstName(tok, entry.title, titleLower);
          if (res) {
            sum += res.score;
          } else if (subLower && subLower.indexOf(tok) !== -1) {
            sum += 120;
          } else if (entry.group.toLowerCase().indexOf(tok) !== -1) {
            sum += 80;
          } else {
            ok = false;
            break;
          }
        }
        if (ok) scored.push({ entry, score: sum });
      }
      scored.sort((a, b) => b.score - a.score);
      this.filtered = scored.slice(0, 32).map((s) => s.entry);
    }

    this.renderList();
  }

  private renderList(): void {
    this.listEl.innerHTML = "";
    if (this.filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "palette-empty";
      empty.textContent = "No matching commands or folders";
      this.listEl.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    let lastGroup = "";

    for (let i = 0; i < this.filtered.length; i++) {
      const entry = this.filtered[i]!;
      if (entry.group !== lastGroup) {
        lastGroup = entry.group;
        const hdr = document.createElement("div");
        hdr.className = "palette-group";
        hdr.textContent = entry.group;
        frag.appendChild(hdr);
      }

      const row = document.createElement("button");
      row.type = "button";
      row.className = "palette-row" + (i === this.activeIdx ? " active" : "");
      row.dataset.idx = String(i);
      row.innerHTML =
        `<span class="palette-row-main">` +
        `<span class="palette-title">${escapeHtml(entry.title)}</span>` +
        (entry.subtitle ? `<span class="palette-sub">${escapeHtml(entry.subtitle)}</span>` : "") +
        `</span>` +
        (entry.shortcut ? `<kbd class="kbd">${escapeHtml(entry.shortcut)}</kbd>` : "");

      row.addEventListener("mouseenter", () => {
        this.activeIdx = i;
        this.updateActiveRow(false);
      });
      row.addEventListener("click", () => {
        this.close();
        entry.run();
      });
      frag.appendChild(row);
    }

    this.listEl.appendChild(frag);
  }

  private updateActiveRow(scroll = true): void {
    const rows = this.listEl.querySelectorAll<HTMLElement>(".palette-row");
    rows.forEach((row) => {
      const idx = parseInt(row.dataset.idx || "-1", 10);
      const isAct = idx === this.activeIdx;
      row.classList.toggle("active", isAct);
      if (isAct && scroll) {
        row.scrollIntoView({ block: "nearest" });
      }
    });
  }
}
