import test from "node:test";
import assert from "node:assert/strict";
import {
  makeMediaCacheKey,
  planLruEviction,
  type CacheMetaEntry
} from "../../src/client/core/mediaCache";

test("cache key invalidates cleanly when file size or mtime changes", () => {
  const k1 = makeMediaCacheKey({ key: "/sfx/hit.wav", size: 1000, mtime: 1700000 });
  const k2 = makeMediaCacheKey({ key: "/sfx/hit.wav", size: 1024, mtime: 1700000 });
  const k3 = makeMediaCacheKey({ key: "/sfx/hit.wav", size: 1000, mtime: 1700500 });
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.equal(k1, makeMediaCacheKey({ key: "/sfx/hit.wav", size: 1000, mtime: 1700000.8 }));
});

test("plans LRU eviction oldest-first until under byte cap", () => {
  const entries: CacheMetaEntry[] = [
    { key: "b", kind: "thumb", relFile: "thumbs/b.webp", bytes: 400, atime: 200 },
    { key: "a", kind: "thumb", relFile: "thumbs/a.webp", bytes: 500, atime: 100 },
    { key: "c", kind: "waveform", relFile: "waveforms/c.json", bytes: 300, atime: 300 }
  ];

  // Under budget -> evict nothing
  assert.deepEqual(planLruEviction(entries, 1200), []);

  // Total 1200, cap 700 -> evict oldest 'a' (500) -> remaining 700 <= 700
  const ev1 = planLruEviction(entries, 700);
  assert.deepEqual(
    ev1.map((e) => e.key),
    ["a"]
  );

  // Total 1200, cap 350 -> evict 'a' (500) and 'b' (400) -> remaining 300 <= 350
  const ev2 = planLruEviction(entries, 350);
  assert.deepEqual(
    ev2.map((e) => e.key),
    ["a", "b"]
  );
});
