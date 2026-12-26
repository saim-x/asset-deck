import type * as FsType from "node:fs";
import type * as PathType from "node:path";
import type * as OsType from "node:os";
import type * as CpType from "node:child_process";
import type * as CryptoType from "node:crypto";

export interface NodeBridge {
  fs: typeof FsType;
  path: typeof PathType;
  os: typeof OsType;
  cp: typeof CpType;
  crypto: typeof CryptoType;
  platform: string;
}

interface CepWindow extends Window {
  cep_node?: { require?: (id: string) => unknown };
  cep?: {
    fs?: {
      showOpenDialogEx?: (
        allowMultipleSelection: boolean,
        chooseDirectory: boolean,
        title: string,
        initialPath: string,
        fileTypes: string[]
      ) => { err: number; data: string[] };
    };
  };
  __adobe_cep__?: {
    evalScript?: (script: string, cb: (res: string) => void) => void;
  };
  __ASSET_DECK_MOCK__?: MockBridge;
}

export interface MockBridge {
  folders?: string[];
  dataDir?: string;
  cacheStats?: {
    totalBytes: number;
    thumbBytes: number;
    waveformBytes: number;
    renderBytes: number;
    thumbCount: number;
    waveformCount: number;
    renderCount: number;
  };
  pickFolder?: () => Promise<string | null>;
  scanFolders?: (folders: string[]) => { items: unknown[]; folderMeta: unknown[] };
  evalScript?: (script: string) => string;
  getFreeBytes?: () => number;
  revealPath?: (p: string) => void;
}

let cachedNode: NodeBridge | null | undefined;

export function getCepWindow(): CepWindow {
  return window as unknown as CepWindow;
}

export function getNodeBridge(): NodeBridge | null {
  if (cachedNode !== undefined) return cachedNode;
  const w = getCepWindow();
  let req: ((id: string) => unknown) | null = null;
  if (w.cep_node && typeof w.cep_node.require === "function") {
    req = w.cep_node.require;
  } else if (typeof (globalThis as unknown as { require?: (id: string) => unknown }).require === "function") {
    req = (globalThis as unknown as { require: (id: string) => unknown }).require;
  }
  if (!req) {
    cachedNode = null;
    return null;
  }
  try {
    const fs = req("fs") as typeof FsType;
    const path = req("path") as typeof PathType;
    const os = req("os") as typeof OsType;
    const cp = req("child_process") as typeof CpType;
    const crypto = req("crypto") as typeof CryptoType;
    cachedNode = {
      fs,
      path,
      os,
      cp,
      crypto,
      platform: typeof process !== "undefined" ? process.platform : os.platform()
    };
    return cachedNode;
  } catch {
    cachedNode = null;
    return null;
  }
}

export function isMacPlatform(): boolean {
  const nb = getNodeBridge();
  if (nb) return nb.platform === "darwin";
  return typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent);
}

export function getDefaultAppDataDir(nb: NodeBridge): string {
  const home = nb.os.homedir();
  if (nb.platform === "darwin") {
    return nb.path.join(home, "Library", "Application Support", "AssetDeck");
  }
  if (nb.platform === "win32") {
    const base =
      (typeof process !== "undefined" && process.env && process.env.LOCALAPPDATA) ||
      nb.path.join(home, "AppData", "Local");
    return nb.path.join(base, "AssetDeck");
  }
  return nb.path.join(home, ".config", "asset-deck");
}

export function ensureDirSync(nb: NodeBridge | null, dir: string): void {
  if (!nb || !dir) return;
  try {
    if (!nb.fs.existsSync(dir)) {
      nb.fs.mkdirSync(dir, { recursive: true });
    }
  } catch {
    // ignore permission errors gracefully
  }
}

export function getFreeDiskBytes(targetDir: string): number | null {
  const mock = getCepWindow().__ASSET_DECK_MOCK__;
  if (mock && typeof mock.getFreeBytes === "function") {
    return mock.getFreeBytes();
  }
  const nb = getNodeBridge();
  if (!nb || !targetDir) return null;
  try {
    let probe = targetDir;
    while (probe && !nb.fs.existsSync(probe)) {
      const parent = nb.path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (!probe || !nb.fs.existsSync(probe)) return null;
    if (typeof nb.fs.statfsSync === "function") {
      const stats = nb.fs.statfsSync(probe);
      return Number(stats.bavail) * Number(stats.bsize);
    }
  } catch {
    // fallback unavailable
  }
  return null;
}

export async function pickFolderNative(title = "Select asset folder", initialPath = ""): Promise<string | null> {
  const w = getCepWindow();
  if (w.__ASSET_DECK_MOCK__ && typeof w.__ASSET_DECK_MOCK__.pickFolder === "function") {
    return w.__ASSET_DECK_MOCK__.pickFolder();
  }

  // 1. Native Adobe CEP dialog (modern OS dialog on both Windows & macOS)
  if (w.cep && w.cep.fs && typeof w.cep.fs.showOpenDialogEx === "function") {
    try {
      const res = w.cep.fs.showOpenDialogEx(false, true, title, initialPath || "", []);
      if (res && res.err === 0 && Array.isArray(res.data) && res.data.length > 0 && res.data[0]) {
        return res.data[0];
      }
      if (res && res.err === 0) return null; // User cancelled
    } catch {
      // fall through to OS fallback
    }
  }

  const nb = getNodeBridge();
  if (!nb) return null;

  // 2. macOS AppleScript native Finder folder sheet
  if (nb.platform === "darwin") {
    return new Promise((resolve) => {
      const safeTitle = title.replace(/"/g, '\\"');
      nb.cp.execFile(
        "osascript",
        ["-e", `POSIX path of (choose folder with prompt "${safeTitle}")`],
        (err, stdout) => {
          if (err) return resolve(null);
          const chosen = String(stdout || "").trim().replace(/\/+$/, "");
          resolve(chosen || null);
        }
      );
    });
  }

  // 3. Windows modern Explorer folder dialog fallback (via OpenFileDialog ValidateNames=false)
  if (nb.platform === "win32") {
    return new Promise((resolve) => {
      const safeTitle = title.replace(/'/g, "''");
      const ps = [
        "Add-Type -AssemblyName System.Windows.Forms;",
        "$d = New-Object System.Windows.Forms.OpenFileDialog;",
        `$d.Title = '${safeTitle}';`,
        "$d.ValidateNames = $false;",
        "$d.CheckFileExists = $false;",
        "$d.CheckPathExists = $true;",
        "$d.FileName = 'Select Folder';",
        "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {",
        "  $p = [System.IO.Path]::GetDirectoryName($d.FileName);",
        "  if ($p) { [Console]::Write($p) }",
        "}"
      ].join(" ");
      nb.cp.execFile("powershell.exe", ["-NoProfile", "-Sta", "-Command", ps], (err, stdout) => {
        if (err) return resolve(null);
        const chosen = String(stdout || "").trim();
        resolve(chosen || null);
      });
    });
  }

  return null;
}

export function revealInFileManager(filePath: string): boolean {
  const w = getCepWindow();
  if (w.__ASSET_DECK_MOCK__ && typeof w.__ASSET_DECK_MOCK__.revealPath === "function") {
    w.__ASSET_DECK_MOCK__.revealPath(filePath);
    return true;
  }
  const nb = getNodeBridge();
  if (!nb || !filePath) return false;
  try {
    if (nb.platform === "win32") {
      const child = nb.cp.spawn("explorer.exe", ["/select," + filePath], {
        detached: true,
        stdio: "ignore"
      });
      child.unref();
      return true;
    }
    if (nb.platform === "darwin") {
      const child = nb.cp.spawn("open", ["-R", filePath], {
        detached: true,
        stdio: "ignore"
      });
      child.unref();
      return true;
    }
    const child = nb.cp.spawn("xdg-open", [nb.path.dirname(filePath)], {
      detached: true,
      stdio: "ignore"
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback to execCommand
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function toFileUrl(filePath: string): string {
  if (!filePath) return "";
  if (/^(data:|blob:|https?:|file:)/i.test(filePath)) return filePath;
  const norm = String(filePath).replace(/\\/g, "/");
  const winDrive = norm.match(/^([a-zA-Z]:)\/(.*)$/);
  if (winDrive) {
    const encoded = winDrive[2]!.split("/").map(encodeURIComponent).join("/");
    return "file:///" + winDrive[1] + "/" + encoded;
  }
  const encoded = norm
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return "file://" + (encoded.startsWith("/") ? encoded : "/" + encoded);
}

export function normalizePathKey(filePath: string): string {
  return String(filePath || "")
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "")
    .toLowerCase();
}

export function formatBytes(bytes: number): string {
  if (!isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return Math.round(bytes) + " B";
  if (bytes < 1048576) return Math.round(bytes / 1024) + " KB";
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + " MB";
  return (bytes / 1073741824).toFixed(2) + " GB";
}

export function formatDuration(sec: number | undefined): string {
  if (typeof sec !== "number" || !isFinite(sec) || sec < 0) return "";
  if (sec < 10) return "0:0" + sec.toFixed(1);
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ":" + (s < 10 ? "0" : "") + s;
}

export function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function hashString(input: string): string {
  // Fast deterministic FNV-1a 64-bit-like hex hash (works both in Node and browser)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
