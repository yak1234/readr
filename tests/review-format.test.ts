import { test } from "node:test";
import assert from "node:assert/strict";
import { intervalLabel, markedSentence, sourceLine, backIn } from "../src/lib/review-format";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

test("intervalLabel names the wait in its largest whole unit", () => {
  assert.equal(intervalLabel(30_000), "1 minute");
  assert.equal(intervalLabel(MIN), "1 minute");
  assert.equal(intervalLabel(10 * MIN), "10 minutes");
  assert.equal(intervalLabel(5 * HOUR + 20 * MIN), "5 hours");
  assert.equal(intervalLabel(5 * HOUR + 40 * MIN), "6 hours");
  assert.equal(intervalLabel(DAY), "1 day");
  assert.equal(intervalLabel(4 * DAY + 3 * HOUR), "4 days");
  assert.equal(intervalLabel(45 * DAY), "1.5 months");
  assert.equal(intervalLabel(400 * DAY), "1.1 years");
});

test("intervalLabel rounds: a wait a moment short of a unit still reads as that unit", () => {
  assert.equal(intervalLabel(4 * DAY - 2000), "4 days");
  assert.equal(intervalLabel(15 * HOUR - 1000), "15 hours");
  assert.equal(intervalLabel(DAY - 1000), "1 day");
  assert.equal(intervalLabel(60 * MIN - 1000), "1 hour");
  assert.equal(intervalLabel(30 * DAY - 1000), "1 month");
});

test("backIn says when learning cards return", () => {
  assert.equal(backIn(9.5 * MIN), "Back in 10 min");
  assert.equal(backIn(20_000), "Back in 1 min");
  assert.equal(backIn(2 * HOUR + 10 * MIN), "Back in 2 h 10 min");
});

test("markedSentence uses the stored span", () => {
  assert.deepEqual(markedSentence("Il a été mis en cause hier.", [9, 21], "mettre en cause"), ["Il a été ", "mis en cause", " hier."]);
});

test("markedSentence counts the span in UTF-16 units", () => {
  const s = "😀 Le café est chaud.";
  assert.deepEqual(markedSentence(s, [6, 10], "café"), ["😀 Le ", "café", " est chaud."]);
});

test("a legacy example without a span falls back to matching the form, ignoring case", () => {
  assert.deepEqual(markedSentence("Archives ouvertes.", null, "archives"), ["", "Archives", " ouvertes."]);
  assert.deepEqual(markedSentence("Archives et archives.", null, "archives"), ["Archives et ", "archives", "."], "as written first");
});

test("a fallback match inside a longer word marks the whole word", () => {
  assert.deepEqual(markedSentence("Les archives sont ouvertes.", null, "archive"), ["Les ", "archives", " sont ouvertes."]);
});

test("the legacy fallback widens by the language's word boundaries (Intl.Segmenter)", () => {
  assert.deepEqual(markedSentence("قال الوزير إن الحكومة ستعمل.", null, "وزير"), ["قال ", "الوزير", " إن الحكومة ستعمل."]);
  assert.deepEqual(markedSentence("C'est l'archiviste.", null, "archiv"), ["C'est ", "l'archiviste", "."]);
});

test("a span outside the sentence, or a form not in it, marks nothing", () => {
  assert.deepEqual(markedSentence("Bonjour.", [3, 40], "zzz"), ["Bonjour.", "", ""]);
  assert.deepEqual(markedSentence("Bonjour.", null, "zzz"), ["Bonjour.", "", ""]);
});

test("Arabic: the span marks the phrase", () => {
  const s = "قال الوزير إن الحكومة ستعمل.";
  assert.deepEqual(markedSentence(s, [4, 10], "وزير"), ["قال ", "الوزير", " إن الحكومة ستعمل."]);
});

test("sourceLine: an article is its outlet (isolated: it may be Arabic) and the day it was met", () => {
  const now = new Date(2026, 10, 9, 12);
  assert.equal(sourceLine({ sourceKind: "article", sourceName: "Le Monde", sourceTitle: "Les archives", at: new Date(2026, 10, 3, 9).getTime() }, now), "\u2068Le Monde\u2069 · 3 Nov");
  assert.equal(sourceLine({ sourceKind: "article", sourceName: "Le Monde", sourceTitle: null, at: new Date(2025, 5, 1).getTime() }, now), "\u2068Le Monde\u2069 · 1 Jun 2025");
});

test("sourceLine: radio and TV give the time, with the day unless it was today", () => {
  const now = new Date(2026, 10, 9, 18);
  assert.equal(sourceLine({ sourceKind: "radio", sourceName: "Asharq", sourceTitle: "Asharq", at: new Date(2026, 10, 9, 14, 5).getTime() }, now), "\u2068Asharq\u2069 · 14:05");
  assert.equal(sourceLine({ sourceKind: "tv", sourceName: "France 24", sourceTitle: null, at: new Date(2026, 10, 7, 8, 30).getTime() }, now), "\u2068France 24\u2069 · 7 Nov, 08:30");
});

test("sourceLine without a name falls back to the title, then to the date alone", () => {
  const now = new Date(2026, 10, 9, 12);
  const at = new Date(2026, 10, 3).getTime();
  assert.equal(sourceLine({ sourceKind: "article", sourceName: null, sourceTitle: "Ancien", at }, now), "\u2068Ancien\u2069 · 3 Nov");
  assert.equal(sourceLine({ sourceKind: "article", sourceName: null, sourceTitle: null, at }, now), "3 Nov");
});
