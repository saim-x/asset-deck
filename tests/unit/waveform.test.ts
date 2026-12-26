import test from "node:test";
import assert from "node:assert/strict";
import {
  extractPeaksFromAudioBuffer,
  extractPeaksFromChannelData
} from "../../src/client/core/waveform";
import {
  encodeAudioBufferToWav,
  estimateAudioBufferBytes,
  MAX_WEBAUDIO_COMPRESSED_BYTES,
  MAX_WEBAUDIO_UNCOMPRESSED_BYTES,
  shouldUseWebAudioDecode
} from "../../src/client/core/audioEngine";

test("extracts normalized 0..255 peaks with transient accuracy", () => {
  const silent = new Float32Array(1024);
  const silentPeaks = extractPeaksFromChannelData(silent, 32);
  assert.equal(silentPeaks.length, 32);
  assert.ok(silentPeaks.every((v) => v === 0));

  const impulse = new Float32Array(3200);
  // Put strong signal in bucket index 8 (samples 800..899)
  for (let i = 800; i < 900; i++) {
    impulse[i] = Math.sin(i * 0.25);
  }
  const peaks = extractPeaksFromChannelData(impulse, 32);
  assert.equal(peaks[8], 255);
  assert.equal(peaks[0], 0);
  assert.equal(peaks[31], 0);
});

test("encodes valid 16-bit PCM RIFF/WAVE binary payload", () => {
  const sampleRate = 48000;
  const frames = 480; // 10ms
  const ch0 = new Float32Array(frames);
  const ch1 = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    ch0[i] = 0.5;
    ch1[i] = -0.5;
  }

  const wav = encodeAudioBufferToWav({
    numberOfChannels: 2,
    sampleRate,
    length: frames,
    getChannelData: (c) => (c === 0 ? ch0 : ch1)
  });

  const ascii = (start: number, end: number) =>
    String.fromCharCode(...wav.slice(start, end));

  assert.equal(ascii(0, 4), "RIFF");
  assert.equal(ascii(8, 12), "WAVE");
  assert.equal(ascii(12, 16), "fmt ");
  assert.equal(ascii(36, 40), "data");

  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 2); // Stereo
  assert.equal(view.getUint32(24, true), sampleRate);
  assert.equal(view.getUint16(34, true), 16); // 16-bit
  assert.equal(view.getUint32(40, true), frames * 2 * 2);
  assert.equal(wav.byteLength, 44 + frames * 4);

  // Verify first stereo sample frame (~+16384, ~-16384)
  assert.ok(Math.abs(view.getInt16(44, true) - 16384) <= 2);
  assert.ok(Math.abs(view.getInt16(46, true) + 16384) <= 2);
});

test("extractPeaksFromAudioBuffer averages stereo channels accurately without buffer copy", () => {
  const frames = 3200;
  const ch0 = new Float32Array(frames);
  const ch1 = new Float32Array(frames);
  // Put loud left-only transient in bucket 4 (samples 400..499) and full stereo in bucket 16
  for (let i = 400; i < 500; i++) ch0[i] = 0.8;
  for (let i = 1600; i < 1700; i++) {
    ch0[i] = 0.8;
    ch1[i] = 0.8;
  }

  const fakeBuf = {
    numberOfChannels: 2,
    length: frames,
    getChannelData: (c: number) => (c === 0 ? ch0 : ch1)
  } as unknown as AudioBuffer;

  const peaks = extractPeaksFromAudioBuffer(fakeBuf, 32);
  assert.equal(peaks.length, 32);
  assert.equal(peaks[16], 255);
  // Half amplitude (0.4 vs 0.8) with perceptual 0.82 power curve -> ~144
  assert.ok(peaks[4]! >= 140 && peaks[4]! <= 148);
  assert.equal(peaks[0], 0);
});

test("shouldUseWebAudioDecode routes oversized compressed and uncompressed audio to streaming fallback", () => {
  // Small SFX and music clips stay on Web Audio (instant pitch/reverse/trim)
  assert.equal(shouldUseWebAudioDecode({ ext: ".mp3", size: 500 * 1024 }), true);
  assert.equal(shouldUseWebAudioDecode({ ext: ".mp3", size: MAX_WEBAUDIO_COMPRESSED_BYTES }), true);
  assert.equal(shouldUseWebAudioDecode({ ext: ".wav", size: MAX_WEBAUDIO_UNCOMPRESSED_BYTES }), true);
  assert.equal(shouldUseWebAudioDecode({ ext: ".aiff", size: 15 * 1024 * 1024 }), true);

  // Large compressed tracks (e.g. 41 MB extended OST or 1 GB 10-hour MP3) must NEVER decode to multi-GB PCM
  assert.equal(shouldUseWebAudioDecode({ ext: ".mp3", size: MAX_WEBAUDIO_COMPRESSED_BYTES + 1 }), false);
  assert.equal(shouldUseWebAudioDecode({ ext: ".mp3", size: 41 * 1024 * 1024 }), false);
  assert.equal(shouldUseWebAudioDecode({ ext: ".mp3", size: 1024 * 1024 * 1024 }), false);
  assert.equal(shouldUseWebAudioDecode({ ext: ".ogg", size: 12 * 1024 * 1024 }), false);
  assert.equal(shouldUseWebAudioDecode({ ext: ".wav", size: MAX_WEBAUDIO_UNCOMPRESSED_BYTES + 1 }), false);
  assert.equal(shouldUseWebAudioDecode({ ext: ".mp3", size: 0 }), false);
});

test("estimateAudioBufferBytes computes exact 32-bit float PCM footprint", () => {
  const bytes = estimateAudioBufferBytes({
    numberOfChannels: 2,
    length: 48000 * 10 // 10 seconds stereo @ 48 kHz
  });
  assert.equal(bytes, 48000 * 10 * 2 * 4);
});
