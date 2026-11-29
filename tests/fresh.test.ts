import { test } from "node:test";
import assert from "node:assert/strict";
import { Fresh } from "../src/lib/fresh";
import { nextLiveText } from "../src/lib/live";

test("only items that arrive after the baseline are fresh, and only for the ttl", () => {
  const timers: (() => void)[] = [];
  const f = new Fresh(500, (fn) => timers.push(fn));
  f.observe(["a", "b"]);
  assert.equal(f.has("a"), false);
  f.observe(["a", "b", "c"]);
  assert.equal(f.has("c"), true);
  assert.equal(f.has("a"), false);
  timers.forEach((t) => t());
  assert.equal(f.has("c"), false);
  f.observe(["a", "b", "c"]);
  assert.equal(f.has("c"), false);
});

test("an empty baseline makes everything that follows fresh", () => {
  const f = new Fresh(500, () => {});
  f.observe([]);
  f.observe(["x"]);
  assert.equal(f.has("x"), true);
});

test("a final sentence clears the preview in the same update", () => {
  const s = { partial: "bonjour à tous", error: null };
  assert.deepEqual(nextLiveText(s, { type: "final" }), { partial: "", error: null });
  assert.equal(nextLiveText(s, { type: "partial", text: "la suite" }).partial, "la suite");
  assert.equal(nextLiveText(s, { type: "error", message: "x" }).error, "x");
  assert.equal(nextLiveText(s, { type: "ffmpeg-audio" }), s);
});
