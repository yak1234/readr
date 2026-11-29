import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleRange } from "../src/lib/virtual";

const heights = Array.from({ length: 1000 }, () => 100);

test("only the blocks near the viewport are rendered, the rest become spacers", () => {
  // Viewport 5000-5800 px, 200 px of overscan: blocks 48..60 are in reach.
  const r = visibleRange(heights, 5000, 5800, 200);
  assert.deepEqual([r.from, r.to], [48, 60]);
  assert.equal(r.before, 4800);
  assert.equal(r.after, (1000 - 60) * 100);
  assert.equal(r.before + (r.to - r.from) * 100 + r.after, 100_000);
});

test("at the top and the bottom the range is clamped", () => {
  assert.deepEqual(visibleRange(heights, 0, 800, 200).from, 0);
  const end = visibleRange(heights, 99_300, 100_100, 200);
  assert.equal(end.to, 1000);
  assert.equal(end.after, 0);
});

test("uneven heights are respected and an empty list is fine", () => {
  const r = visibleRange([50, 300, 50, 50, 600, 50], 340, 400, 0);
  assert.deepEqual([r.from, r.to], [1, 3]);
  assert.deepEqual(visibleRange([], 0, 800, 200), { from: 0, to: 0, before: 0, after: 0 });
});

test("a viewport scrolled past the end still renders the last block", () => {
  const r = visibleRange([100, 100], 5000, 5800, 0);
  assert.deepEqual([r.from, r.to], [1, 2]);
});
