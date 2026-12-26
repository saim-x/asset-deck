import type { AssetItem, DurationBucket, HighlightRange, SearchMatch } from "../types";

function isWordBoundaryChar(ch: string): boolean {
  return ch === " " || ch === "-" || ch === "_" || ch === "." || ch === "/" || ch === "\\" || ch === "(" || ch === "[" || ch === "+";
}

function isBoundaryAt(text: string, idx: number): boolean {
  if (idx === 0) return true;
  const prev = text.charAt(idx - 1);
  if (isWordBoundaryChar(prev)) return true;
  const cur = text.charAt(idx);
  // camelCase boundary
  return prev >= "a" && prev <= "z" && cur >= "A" && cur <= "Z";
}

function mergeRanges(ranges: HighlightRange[]): HighlightRange[] {
  if (ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const out: HighlightRange[] = [ranges[0]!];
  for (let i = 1; i < ranges.length; i++) {
    const prev = out[out.length - 1]!;
    const cur = ranges[i]!;
    if (cur.start <= prev.end) {
      if (cur.end > prev.end) prev.end = cur.end;
    } else {
      out.push(cur);
    }
  }
  return out;
}

export interface TokenScoreResult {
  score: number;
  ranges: HighlightRange[];
}

/**
 * Scores a single lowercase query token against a display name.
 * Returns null if the token does not match the name.
 */
export function scoreTokenAgainstName(
  token: string,
  nameOrig: string,
  nameLower: string
): TokenScoreResult | null {
  const tLen = token.length;
  const nLen = nameLower.length;
  if (tLen === 0) return { score: 1, ranges: [] };
  if (tLen > nLen) return null;

  // 1. Exact match
  if (nameLower === token) {
    return { score: 1000, ranges: [{ start: 0, end: nLen }] };
  }

  // 2. Prefix match
  if (nameLower.startsWith(token)) {
    const lenPenalty = Math.min(80, (nLen - tLen) * 1.2);
    return { score: 680 - lenPenalty, ranges: [{ start: 0, end: tLen }] };
  }

  // 3. Substring match (prefer word-boundary occurrence)
  let bestSubIdx = -1;
  let searchFrom = 0;
  while (searchFrom <= nLen - tLen) {
    const idx = nameLower.indexOf(token, searchFrom);
    if (idx === -1) break;
    if (isBoundaryAt(nameOrig, idx)) {
      bestSubIdx = idx;
      break;
    }
    if (bestSubIdx === -1) bestSubIdx = idx;
    searchFrom = idx + 1;
  }
  if (bestSubIdx !== -1) {
    const atBoundary = isBoundaryAt(nameOrig, bestSubIdx);
    const base = atBoundary ? 480 : 340;
    const posPenalty = Math.min(120, bestSubIdx * (atBoundary ? 1.5 : 2.2));
    const lenPenalty = Math.min(40, (nLen - tLen) * 0.4);
    return {
      score: base - posPenalty - lenPenalty,
      ranges: [{ start: bestSubIdx, end: bestSubIdx + tLen }]
    };
  }

  // 4. Fast subsequence existence check before allocating arrays
  if (tLen >= 2) {
    let checkTi = 0;
    const firstCode = token.charCodeAt(0);
    let firstPos = nameLower.indexOf(token.charAt(0));
    if (firstPos === -1) return null;
    for (let i = firstPos; i < nLen && checkTi < tLen; i++) {
      if (nameLower.charCodeAt(i) === token.charCodeAt(checkTi)) {
        checkTi++;
      }
    }
    if (checkTi !== tLen) return null;
    void firstCode;
  }

  // 5. Acronym match (token chars match word-start characters in order)
  if (tLen >= 2 && tLen <= 12) {
    const acronymIndices: number[] = [];
    let ti = 0;
    for (let i = 0; i < nLen && ti < tLen; i++) {
      if (isBoundaryAt(nameOrig, i) && nameLower.charCodeAt(i) === token.charCodeAt(ti)) {
        acronymIndices.push(i);
        ti++;
      }
    }
    if (ti === tLen) {
      const span = acronymIndices[tLen - 1]! - acronymIndices[0]!;
      const ranges = acronymIndices.map((idx) => ({ start: idx, end: idx + 1 }));
      return { score: 310 - Math.min(60, span * 0.8), ranges };
    }
  }

  // 6. Compact subsequence match (require >= 2 chars to avoid noisy 1-char fuzz)
  if (tLen < 2) return null;

  let ti = 0;
  let score = 0;
  let consecutive = 0;
  let lastIdx = -1;
  const matched: number[] = [];

  for (let i = 0; i < nLen && ti < tLen; i++) {
    if (nameLower.charCodeAt(i) === token.charCodeAt(ti)) {
      if (lastIdx !== -1 && i === lastIdx + 1) {
        consecutive++;
        score += 18 + consecutive * 6;
      } else {
        consecutive = 0;
        if (lastIdx !== -1) {
          score -= Math.min(14, (i - lastIdx - 1) * 1.8);
        }
        score += 8;
      }
      if (isBoundaryAt(nameOrig, i)) {
        score += 24;
      }
      matched.push(i);
      lastIdx = i;
      ti++;
    }
  }

  if (ti !== tLen) return null;

  const span = matched[tLen - 1]! - matched[0]! + 1;
  // Reject wildly scattered false positives
  if (span > tLen * 5 + 8) return null;

  const finalScore = Math.max(40, 160 + score - span * 0.9);
  const ranges: HighlightRange[] = [];
  let rStart = matched[0]!;
  let rEnd = rStart + 1;
  for (let k = 1; k < matched.length; k++) {
    const idx = matched[k]!;
    if (idx === rEnd) {
      rEnd = idx + 1;
    } else {
      ranges.push({ start: rStart, end: rEnd });
      rStart = idx;
      rEnd = idx + 1;
    }
  }
  ranges.push({ start: rStart, end: rEnd });

  return { score: finalScore, ranges };
}

/**
 * Evaluates a multi-token query against an AssetItem (plus optional item tags).
 * Returns null if any token fails to match.
 */
export function matchAssetQuery(
  item: AssetItem,
  tokens: string[],
  itemTags?: string[]
): SearchMatch | null {
  if (tokens.length === 0) {
    return { item, score: 0, nameRanges: [] };
  }

  const nameOrig = item.name;
  const nameLower = nameOrig.toLowerCase();
  let totalScore = 0;
  const allRanges: HighlightRange[] = [];
  let tagsLower: string | null = null;
  let folderLower: string | null = null;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const nameRes = scoreTokenAgainstName(tok, nameOrig, nameLower);
    if (nameRes) {
      totalScore += nameRes.score;
      for (let r = 0; r < nameRes.ranges.length; r++) {
        allRanges.push(nameRes.ranges[r]!);
      }
      continue;
    }

    // Secondary checks: extension, folder path, tags
    if (item.ext === "." + tok || item.ext === tok) {
      totalScore += 140;
      continue;
    }

    if (itemTags && itemTags.length > 0) {
      if (tagsLower === null) tagsLower = itemTags.join(" ").toLowerCase();
      if (tagsLower.indexOf(tok) !== -1) {
        totalScore += 170;
        continue;
      }
    }

    if (folderLower === null) folderLower = item.folderLabel.toLowerCase();
    const fIdx = folderLower.indexOf(tok);
    if (fIdx !== -1) {
      totalScore += 110 - Math.min(40, fIdx * 0.5);
      continue;
    }

    return null;
  }

  return {
    item,
    score: totalScore,
    nameRanges: mergeRanges(allRanges)
  };
}

export function tokenizeQuery(query: string): string[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];
  return trimmed.split(/\s+/).filter(Boolean);
}

export function matchesDurationBucket(duration: number | undefined, bucket: DurationBucket): boolean {
  if (bucket === "all") return true;
  if (typeof duration !== "number" || !isFinite(duration) || duration <= 0) return false;
  if (bucket === "short") return duration < 2;
  if (bucket === "medium") return duration >= 2 && duration < 10;
  if (bucket === "long") return duration >= 10 && duration <= 60;
  return duration > 60;
}

/**
 * Runs ranked fuzzy search over a candidate array.
 * Designed to execute in <10ms across 10,000+ items.
 */
export function rankFuzzySearch(
  items: AssetItem[],
  query: string,
  tagsByKey?: Record<string, string[]>
): SearchMatch[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) {
    return items.map((item) => ({ item, score: 0, nameRanges: [] }));
  }

  const matches: SearchMatch[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    const res = matchAssetQuery(it, tokens, tagsByKey ? tagsByKey[it.key] : undefined);
    if (res) matches.push(res);
  }

  matches.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
  return matches;
}
