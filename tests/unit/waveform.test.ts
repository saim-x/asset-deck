import test from "node:test";
import assert from "node:assert/strict";
import { extractPeaksFromChannelData } from "../../src/client/core/waveform";
import { encodeAudioBufferToWav } from "../../src/client/core/audioEngine";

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
