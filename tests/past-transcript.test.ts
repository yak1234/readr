import { test } from "node:test";
import assert from "node:assert/strict";
import { earlierGroups, pastTranscriptArticle, sentenceKeyOf, sessionTimes } from "../src/lib/past-transcript";
import { liveSentenceIdAt } from "../shared/live-transcript";
import type { LiveSession } from "../shared/live-history";

const now = new Date(2026, 10, 9, 15, 30);
const session = (id: string, start: Date, minutes: number | null, over: Partial<LiveSession> = {}): LiveSession => ({
  id,
  kind: "radio",
  stationId: "fc",
  stationName: "France Culture",
  lang: "fr",
  startedAt: start.getTime(),
  endedAt: minutes === null ? null : start.getTime() + minutes * 60_000,
  target: null,
  ...over,
});

test("earlierGroups: Today, Yesterday, then dates, newest first", () => {
  const groups = earlierGroups(
    [
      session("a", new Date(2026, 10, 9, 14, 2), 38),
      session("b", new Date(2026, 10, 9, 0, 30), 5),
      session("c", new Date(2026, 10, 8, 22, 0), 61),
      session("d", new Date(2026, 10, 3, 8, 15), 20),
      session("e", new Date(2025, 11, 31, 8, 15), 20),
    ],
    now,
  );
  assert.deepEqual(groups.map((g) => [g.label, g.sessions.map((s) => s.id)]), [
    ["Today", ["a", "b"]],
    ["Yesterday", ["c"]],
    ["Tuesday 3 November", ["d"]],
    ["Wednesday 31 December 2025", ["e"]],
  ]);
});

test("sessionTimes: start to end, or just the start while it is open", () => {
  assert.equal(sessionTimes(session("a", new Date(2026, 10, 9, 14, 2), 38)), "14:02 – 14:40");
  assert.equal(sessionTimes(session("a", new Date(2026, 10, 9, 14, 2), null)), "14:02");
  assert.equal(sessionTimes(session("a", new Date(2026, 10, 9, 14, 2), 0.2)), "14:02");
});

test("pastTranscriptArticle: a read-only live-style article whose sentences keep their live ids", () => {
  const s = session("s1", new Date(2026, 10, 8, 22, 0), 61, { kind: "tv", stationName: "France 24" });
  const sentences = [
    { id: "x1", t: 1, text: "Bonsoir.", translation: null },
    { id: "x2", t: 3.5, text: "Voici les titres.", translation: null },
    { id: "x3", t: 40, text: "La bourse monte.", translation: null },
    // A reconnect starts the stream clock again: a new paragraph.
    { id: "x4", t: 2, text: "Nous revoilà.", translation: null },
  ];
  const a = pastTranscriptArticle(s, sentences);
  assert.equal(a.id, "past:s1");
  assert.equal(a.kind, "tv");
  assert.equal(a.live, true);
  assert.equal(a.title, "France 24");
  assert.equal(a.language, "fr");
  assert.equal(a.date, "Sunday 8 November, 22:00 – 23:01");
  assert.deepEqual(a.past, { sessionId: "s1", stationId: "fc" });
  assert.deepEqual(a.blocks.map((b) => b.sentences), [["Bonsoir.", "Voici les titres."], ["La bourse monte."], ["Nous revoilà."]]);
  assert.deepEqual(a.liveIds, [["x1", "x2"], ["x3"], ["x4"]]);
  assert.equal(liveSentenceIdAt(a, "0:1"), "x2");
  assert.equal(sentenceKeyOf(a, "x3"), "1:0");
  assert.equal(sentenceKeyOf(a, "nope"), null);
});

test("pastTranscriptArticle: a long run of close sentences is split into paragraphs", () => {
  const sentences = Array.from({ length: 11 }, (_, i) => ({ id: `s${i}`, t: i * 2, text: `Phrase ${i}.`, translation: null }));
  const a = pastTranscriptArticle(session("s", new Date(2026, 10, 9, 9), 5), sentences);
  assert.deepEqual(a.blocks.map((b) => b.sentences.length), [5, 5, 1]);
  assert.equal(a.cues?.flat().length, 11);
});

test("pastTranscriptArticle: the session's stored translations, under its target", () => {
  const sentences = [
    { id: "a", t: 1, text: "Bonjour.", translation: "Hello." },
    { id: "b", t: 2, text: "Il pleut.", translation: null },
  ];
  assert.deepEqual(pastTranscriptArticle(session("s", new Date(2026, 10, 9, 9), 5, { target: "en" }), sentences).translationsTo, { en: { "Bonjour.": "Hello." } });
  assert.equal(pastTranscriptArticle(session("s", new Date(2026, 10, 9, 9), 5), sentences).translationsTo, undefined);
});
