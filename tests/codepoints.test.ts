import test from "node:test";
import assert from "node:assert/strict";
import { toCodePoints, toUtf16 } from "../electron/codepoints";

test("offsets are unchanged in text without astral characters", () => {
  const s = "Il a mis en cause";
  assert.equal(toCodePoints(s, 5), 5);
  assert.equal(toUtf16(s, 5), 5);
});

test("an emoji is two UTF-16 units but one code point, both ways", () => {
  const s = "😀 mis en cause";
  assert.equal(toCodePoints(s, s.indexOf("mis")), 2);
  assert.equal(toUtf16(s, 2), s.indexOf("mis"));
  assert.equal(toUtf16(s, Array.from(s).length), s.length);
});

test("a word after an emoji: its UTF-16 index is one more than its code-point offset", () => {
  assert.equal(toCodePoints("😀 il y, a", 6), 5);
});
