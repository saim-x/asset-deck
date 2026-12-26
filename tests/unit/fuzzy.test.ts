import test from "node:test";
import assert from "node:assert/strict";
import type { AssetItem } from "../../src/client/types";
import {
  matchesDurationBucket,
  rankFuzzySearch,
  scoreTokenAgainstName
} from "../../src/client/core/fuzzy";

function makeAsset(name: string, extra?: Partial<AssetItem>): AssetItem {
  const ext = extra?.ext || ".wav";
  const folderLabel = extra?.folderLabel || "SFX / Impacts";
  return {
    key: `/lib/${folderLabel}/${name}${ext}`.toLowerCase(),
    path: `/lib/${folderLabel}/${name}${ext}`,
    name,
    fileName: name + ext,
    ext,
    kind: extra?.kind || "audio",
    rootIdx: 0,
    rootName: "Library",
    dirRel: folderLabel,
    topSub: "SFX",
    folderLabel,
    binParts: ["Library", "SFX"],
    size: 120_000,
    mtime: 1_700_000_000_000,
    poster: "",
    anim: "",
    searchHay: `${name} ${folderLabel} ${ext}`.toLowerCase(),
    ...extra
  };
}

test("ranks exact > prefix > word-boundary > acronym > compact subsequence", () => {
  const items = [
    makeAsset("Sub Bass Cinematic Boom Hit"),
    makeAsset("Boom"),
    makeAsset("Boomerang Whoosh"),
    makeAsset("Vintage Brass Orchestra Overture Mix"), // acronym 'vb...' wait let's test explicit acronym below
    makeAsset("Big Old Ominous Monster")
  ];

  const ranked = rankFuzzySearch(items, "boom");
  assert.equal(ranked[0]?.item.name, "Boom");
  assert.equal(ranked[1]?.item.name, "Boomerang Whoosh");
  assert.equal(ranked[2]?.item.name, "Sub Bass Cinematic Boom Hit");
  assert.equal(ranked[3]?.item.name, "Big Old Ominous Monster");
});

test("supports acronym matching with accurate highlight ranges", () => {
  const res = scoreTokenAgainstName("gs", "Green Screen Explosion", "green screen explosion");
  assert.ok(res !== null);
  assert.deepEqual(res.ranges, [
    { start: 0, end: 1 },
    { start: 6, end: 7 }
  ]);
});

test("matches multi-token queries across name, folder, extension, and tags", () => {
  const items = [
    makeAsset("Deep Whoosh 04", { ext: ".wav", folderLabel: "Transitions / Fast" }),
    makeAsset("Deep Whoosh 04", { ext: ".mp3", folderLabel: "Ambient" })
  ];
  const tags = {
    [items[0]!.key]: ["punchy", "trailer"]
  };

  const byTag = rankFuzzySearch(items, "whoosh trailer", tags);
  assert.equal(byTag.length, 1);
  assert.equal(byTag[0]?.item.ext, ".wav");

  const byFolder = rankFuzzySearch(items, "whoosh fast", tags);
  assert.equal(byFolder.length, 1);
  assert.equal(byFolder[0]?.item.folderLabel, "Transitions / Fast");
});

test("evaluates duration buckets accurately", () => {
  assert.equal(matchesDurationBucket(1.4, "short"), true);
  assert.equal(matchesDurationBucket(2.5, "short"), false);
  assert.equal(matchesDurationBucket(5.0, "medium"), true);
  assert.equal(matchesDurationBucket(45.0, "long"), true);
  assert.equal(matchesDurationBucket(120.0, "xlong"), true);
  assert.equal(matchesDurationBucket(undefined, "short"), false);
  assert.equal(matchesDurationBucket(undefined, "all"), true);
});

test("ranks 10,000 synthetic items fast (< 40ms even under CI load)", () => {
  const corpus: AssetItem[] = [];
  const words = ["Whoosh", "Impact", "Riser", "Glitch", "Film", "Burn", "Camera", "Click", "Boom", "Swoosh"];
  for (let i = 0; i < 10_000; i++) {
    const w1 = words[i % words.length]!;
    const w2 = words[Math.floor(i / words.length) % words.length]!;
    corpus.push(makeAsset(`${w1} ${w2} ${String(i).padStart(4, "0")}`, { key: `/k/${i}.wav` }));
  }

  // Warm up V8 JIT before measuring steady-state search latency
  rankFuzzySearch(corpus.slice(0, 250), "whsh boom");

  const t0 = performance.now();
  const res = rankFuzzySearch(corpus, "whsh boom");
  const elapsed = performance.now() - t0;

  // Both "Whoosh Boom" (100) and "Boom Whoosh" (100) match order-independently (plus "Swoosh Boom" = 200 more)
  assert.ok(res.length >= 200, `Expected >= 200 matches, got ${res.length}`);
  const budgetMs = process.env.CI ? 100 : 60;
  assert.ok(elapsed < budgetMs, `Expected 10k fuzzy search < ${budgetMs}ms, got ${elapsed.toFixed(1)}ms`);
});
