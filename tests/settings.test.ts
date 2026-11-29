import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, MAX_NEW_CARDS_PER_DAY, parseSettings } from "../src/lib/settings";

test("parseSettings fills in defaults, and survives nothing or garbage", () => {
  assert.deepEqual(parseSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(parseSettings("{not json"), DEFAULT_SETTINGS);
  assert.equal(parseSettings(JSON.stringify({ fontSize: 120 })).fontSize, 120);
  assert.equal(parseSettings("{}").newCardsPerDay, 20);
});

test("newCardsPerDay is clamped to a whole number from 0 to the maximum", () => {
  const n = (v: unknown) => parseSettings(JSON.stringify({ newCardsPerDay: v })).newCardsPerDay;
  assert.equal(n(35), 35);
  assert.equal(n(0), 0);
  assert.equal(n(-4), 0);
  assert.equal(n(7.8), 7);
  assert.equal(n(10_000), MAX_NEW_CARDS_PER_DAY);
  assert.equal(n("12"), 20, "not a number: the default");
  assert.equal(n(null), 20);
});

test("the left panel shows unless it was hidden", () => {
  assert.equal(DEFAULT_SETTINGS.sidebarHidden, false);
  assert.equal(parseSettings(JSON.stringify({ sidebarHidden: true })).sidebarHidden, true);
});
