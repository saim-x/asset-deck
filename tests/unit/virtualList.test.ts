import test from "node:test";
import assert from "node:assert/strict";
import {
  computeVirtualMetrics,
  computeVirtualWindow,
  MAX_SPACER_PX
} from "../../src/client/ui/virtualList";

test("virtual window stays 1:1 below MAX_SPACER_PX and caps mounted nodes cleanly", () => {
  const metrics = computeVirtualMetrics(800, "hybrid", 164);
  const top = computeVirtualWindow(2500, metrics, 0, 600, 2);
  assert.equal(top.spacerHeight, top.virtualHeight);
  assert.equal(top.startIdx, 0);
  assert.ok(top.endIdx - top.startIdx <= 50);

  const bottom = computeVirtualWindow(2500, metrics, top.spacerHeight - 600, 600, 2);
  assert.equal(bottom.endIdx, 2500);
  assert.ok(bottom.endIdx - bottom.startIdx <= 50);
});

test("compresses virtual spacer safely below browser CSS ceiling for 100,000 and 500,000 items", () => {
  // 1-column narrow grid at 100,000 items has ~20M px virtual height (> Chromium 16.7M px cap)
  const narrowGrid = computeVirtualMetrics(300, "grid", 164);
  assert.equal(narrowGrid.cols, 1);

  for (const total of [100_000, 500_000]) {
    const viewH = 600;
    const top = computeVirtualWindow(total, narrowGrid, 0, viewH, 2);
    assert.ok(top.virtualHeight > MAX_SPACER_PX);
    assert.equal(top.spacerHeight, MAX_SPACER_PX);
    assert.equal(top.startIdx, 0);
    assert.equal(top.offsetY, 0);
    assert.ok(top.endIdx - top.startIdx <= 15);

    const midScroll = (top.spacerHeight - viewH) * 0.5;
    const mid = computeVirtualWindow(total, narrowGrid, midScroll, viewH, 2);
    assert.ok(Math.abs(mid.startIdx - total / 2) < 50);
    assert.ok(mid.endIdx - mid.startIdx <= 15);

    const endScroll = top.spacerHeight - viewH;
    const bottom = computeVirtualWindow(total, narrowGrid, endScroll, viewH, 2);
    assert.equal(bottom.endIdx, total);
    assert.ok(bottom.endIdx - bottom.startIdx <= 15);
    assert.ok(bottom.offsetY <= top.spacerHeight);
  }
});
