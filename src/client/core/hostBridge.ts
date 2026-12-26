import type {
  AssetKind,
  BatchLayout,
  BinMode,
  FrameScaleMode,
  HostActionResult,
  HostPingResult,
  InsertMode
} from "../types";
import { getCepWindow } from "./platform";

export interface InsertAssetRequest {
  path: string;
  kind: AssetKind;
  binParts: string[];
  binMode: BinMode;
  insertMode: InsertMode;
  useFreeTrack: boolean;
  withAudio: boolean;
  volume: number;
  frameScale: FrameScaleMode;
  width?: number;
  height?: number;
  inSeconds?: number;
  outSeconds?: number;
  isRendered?: boolean;
}

export interface ImportAssetRequest {
  path: string;
  binParts: string[];
  binMode: BinMode;
  isRendered?: boolean;
}

/**
 * Encodes a payload into a strictly safe ES3 `AD_HOST.<method>("...")` call string.
 * Double-JSON encodes and escapes U+2028/U+2029 so arbitrary filenames (quotes,
 * apostrophes, backslashes, brackets, emojis, CJK) never corrupt ExtendScript eval.
 */
export function buildHostCall(method: string, payload?: unknown): string {
  if (payload === undefined) {
    return `AD_HOST.${method}()`;
  }
  const innerJson = JSON.stringify(payload);
  const literal = JSON.stringify(innerJson)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return `AD_HOST.${method}(${literal})`;
}

export function evalHostScript(script: string): Promise<string> {
  return new Promise((resolve) => {
    const w = getCepWindow();
    if (w.__ASSET_DECK_MOCK__ && typeof w.__ASSET_DECK_MOCK__.evalScript === "function") {
      try {
        resolve(w.__ASSET_DECK_MOCK__.evalScript(script));
      } catch (e) {
        resolve(JSON.stringify({ ok: false, error: String(e) }));
      }
      return;
    }
    if (w.__adobe_cep__ && typeof w.__adobe_cep__.evalScript === "function") {
      w.__adobe_cep__.evalScript(script, (res) => resolve(res));
    } else {
      resolve('{"ok":false,"error":"Not running inside Adobe Premiere Pro."}');
    }
  });
}

function parseJsonResponse<T extends { ok: boolean; error?: string }>(raw: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return { ok: false, error: raw || "Invalid response from Premiere Pro host." } as T;
  }
}

export async function pingHost(): Promise<HostPingResult> {
  const raw = await evalHostScript(buildHostCall("ping"));
  return parseJsonResponse<HostPingResult>(raw);
}

export async function insertHostAsset(req: InsertAssetRequest): Promise<HostActionResult> {
  const raw = await evalHostScript(buildHostCall("insertAsset", req));
  return parseJsonResponse<HostActionResult>(raw);
}

export async function insertHostBatch(
  items: InsertAssetRequest[],
  layout: BatchLayout
): Promise<HostActionResult> {
  const raw = await evalHostScript(buildHostCall("insertBatch", { items, layout }));
  return parseJsonResponse<HostActionResult>(raw);
}

export async function importHostOnly(req: ImportAssetRequest): Promise<HostActionResult> {
  const raw = await evalHostScript(buildHostCall("importOnly", req));
  return parseJsonResponse<HostActionResult>(raw);
}

export async function importHostBatch(
  items: ImportAssetRequest[],
  binMode: BinMode
): Promise<HostActionResult> {
  const raw = await evalHostScript(buildHostCall("importBatch", { items, binMode }));
  return parseJsonResponse<HostActionResult>(raw);
}
