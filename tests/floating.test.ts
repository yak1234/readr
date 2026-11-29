import { test } from "node:test";
import assert from "node:assert/strict";
import { clampBounds, FLOATING_DEFAULT, FLOATING_MIN, lastSentences, pickGloss, savedWords, wordIsSaved } from "../shared/floating";
import type { Block, LookupResult } from "../shared/types";

const blocks: Block[] = [
  { type: "p", sentences: ["A.", "B."] },
  { type: "p", sentences: ["C."] },
  { type: "p", sentences: ["D.", "E."] },
];

test("lastSentences returns the newest n across paragraph boundaries, in order", () => {
  assert.deepEqual(lastSentences(blocks, 3), [
    { key: "1:0", text: "C." },
    { key: "2:0", text: "D." },
    { key: "2:1", text: "E." },
  ]);
});

test("lastSentences carries live sentence ids when it has them", () => {
  assert.deepEqual(lastSentences(blocks, 2, [["a", "b"], ["c"], ["", "e"]]), [
    { key: "2:0", text: "D." },
    { key: "2:1", text: "E.", liveId: "e" },
  ]);
});

test("lastSentences with n larger than available returns all, and handles empty input", () => {
  assert.deepEqual(lastSentences(blocks, 99).map((s) => s.text), ["A.", "B.", "C.", "D.", "E."]);
  assert.deepEqual(lastSentences([], 4), []);
  assert.deepEqual(lastSentences(blocks, 0), []);
});

const screens = [
  { x: 0, y: 0, width: 1440, height: 900 },
  { x: 1440, y: 0, width: 1920, height: 1080 },
];

test("clampBounds keeps a visible saved position", () => {
  assert.deepEqual(clampBounds({ x: 200, y: 100, width: 500, height: 300 }, screens), { x: 200, y: 100, width: 500, height: 300 });
  assert.deepEqual(clampBounds({ x: 1600, y: 50, width: 420, height: 220 }, screens), { x: 1600, y: 50, width: 420, height: 220 });
});

test("clampBounds brings an off-screen window (a display that is gone) back onto a visible one", () => {
  const out = clampBounds({ x: 5000, y: 3000, width: 420, height: 220 }, [screens[0]]);
  assert.deepEqual(out, { x: 1440 - 420, y: 900 - 220, width: 420, height: 220 });
  const left = clampBounds({ x: -2000, y: -500, width: 420, height: 220 }, [screens[0]]);
  assert.deepEqual(left, { x: 0, y: 0, width: 420, height: 220 });
});

test("clampBounds enforces the minimum and fits a too-big window to the display", () => {
  const small = clampBounds({ x: 10, y: 10, width: 100, height: 50 }, screens);
  assert.equal(small.width, FLOATING_MIN.width);
  assert.equal(small.height, FLOATING_MIN.height);
  const big = clampBounds({ x: 0, y: 0, width: 9000, height: 9000 }, [screens[0]]);
  assert.deepEqual(big, { x: 0, y: 0, width: 1440, height: 900 });
});

test("clampBounds with nothing saved gives the default size and no position", () => {
  assert.deepEqual(clampBounds(null, screens), { ...FLOATING_DEFAULT });
  assert.deepEqual(clampBounds({ width: 500, height: 300 }, screens), { width: 500, height: 300 });
});

const result = (p: Partial<LookupResult>): LookupResult => ({ word: "w", lemma: "", pos: "", morph: {}, ipa: "", senses: [], mtGloss: "", gloss_target: "", dictionary: "ready", dictionaryAvailable: true, ...p });

test("pickGloss prefers the target-language gloss, then the dictionary, then the machine gloss", () => {
  assert.equal(pickGloss(result({ gloss_target: "cat", senses: [{ pos: "n", glosses: ["feline"], tags: [] }], mtGloss: "kitty" })), "cat");
  assert.equal(pickGloss(result({ senses: [{ pos: "n", glosses: ["feline"], tags: [] }], mtGloss: "kitty" })), "feline");
  assert.equal(pickGloss(result({ mtGloss: "kitty" })), "kitty");
  assert.equal(pickGloss(null), "");
});

test("saved words match the cards' forms, ignoring case and curly apostrophes", () => {
  const set = savedWords(["Chantaient", "chanter", "l’école", ""]);
  assert.equal(wordIsSaved(set, "chantaient"), true);
  assert.equal(wordIsSaved(set, "CHANTER"), true);
  assert.equal(wordIsSaved(set, "l'école"), true);
  assert.equal(wordIsSaved(set, "danser"), false);
});

import { onFloatingOpened, onFloatingBringBack } from "../shared/floating";

test("opening the floating player minimises Readr", () => {
  assert.deepEqual(onFloatingOpened({ minimized: false, fullScreen: false }), ["minimize"]);
});

test("opening it leaves a main window that is already minimised, or fullscreen, alone", () => {
  assert.deepEqual(onFloatingOpened({ minimized: true, fullScreen: false }), []);
  assert.deepEqual(onFloatingOpened({ minimized: false, fullScreen: true }), []);
});

test("a title click restores a minimised Readr, then shows and focuses it", () => {
  assert.deepEqual(onFloatingBringBack({ minimized: true }), ["restore", "show", "focus"]);
  assert.deepEqual(onFloatingBringBack({ minimized: false }), ["show", "focus"]);
});
