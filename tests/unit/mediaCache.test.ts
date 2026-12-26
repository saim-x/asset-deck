import test from "node:test";
import assert from "node:assert/strict";
import {
  isEligibleForBackgroundCache,
  makeMediaCacheKey,
  MAX_BG_COMPRESSED_AUDIO_BYTES,
  MAX_BG_IMAGE_BYTES,
  MAX_BG_UNCOMPRESSED_AUDIO_BYTES,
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

test("isEligibleForBackgroundCache enforces RAM-safe limits and skips pre-rendered previews", () => {
  // Small raw audio without existing preview is eligible
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "audio",
      ext: ".mp3",
      size: 512 * 1024,
      poster: ""
    }),
    true
  );

  // Audio with an existing _Mister Horse Previews PNG must NOT be decoded in background
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "audio",
      ext: ".mp3",
      size: 512 * 1024,
      poster: "/pack/_Mister Horse Previews/whoosh.mp3.png"
    }),
    false
  );

  // Audio that already has peaks is skipped
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "audio",
      ext: ".wav",
      size: 1024 * 1024,
      poster: "",
      peaks: [10, 20, 30]
    }),
    false
  );

  // Oversized compressed audio (>4 MB MP3) and oversized WAV (>12 MB) are blocked from background PCM decode
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "audio",
      ext: ".mp3",
      size: MAX_BG_COMPRESSED_AUDIO_BYTES + 1,
      poster: ""
    }),
    false
  );
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "audio",
      ext: ".mp3",
      size: 41 * 1024 * 1024,
      poster: ""
    }),
    false
  );
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "audio",
      ext: ".wav",
      size: MAX_BG_UNCOMPRESSED_AUDIO_BYTES,
      poster: ""
    }),
    true
  );
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "audio",
      ext: ".wav",
      size: MAX_BG_UNCOMPRESSED_AUDIO_BYTES + 1,
      poster: ""
    }),
    false
  );

  // Raw video without poster/cachedThumb is eligible at ANY size (header/keyframe-only seeking)
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "video",
      ext: ".mp4",
      size: 8 * 1024 * 1024,
      poster: ""
    }),
    true
  );
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "video",
      ext: ".wmv",
      size: 4 * 1024 * 1024 * 1024, // 4 GB long-duration video
      poster: ""
    }),
    true
  );
  assert.equal(
    isEligibleForBackgroundCache({
      kind: "video",
      ext: ".mp4",
      size: 8 * 1024 * 1024,
      poster: "/pack/_Mister Horse Previews/clip.mp4.jpg"
    }),
    false
  );

  // Exotic non-browser images (.psd/.heic/.tga/.exr) without poster get cached thumbs up to 100 MB
  assert.equal(
    isEligibleForBackgroundCache({ kind: "image", ext: ".psd", size: 12 * 1024 * 1024, poster: "" }),
    true
  );
  assert.equal(
    isEligibleForBackgroundCache({ kind: "image", ext: ".exr", size: MAX_BG_IMAGE_BYTES + 1, poster: "" }),
    false
  );

  // Zero-byte files and native images that already have poster are never background-decoded
  assert.equal(
    isEligibleForBackgroundCache({ kind: "audio", ext: ".mp3", size: 0, poster: "" }),
    false
  );
  assert.equal(
    isEligibleForBackgroundCache({ kind: "image", ext: ".png", size: 1024, poster: "/a.png" }),
    false
  );
});
