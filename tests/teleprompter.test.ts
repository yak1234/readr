import { test } from "node:test";
import assert from "node:assert/strict";
import { TELEPROMPTER_FROM, newestCues, teleprompterLines } from "../src/lib/teleprompter";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import type { Article } from "../shared/types";

const cues = [
  { key: "0:0", text: "Bonsoir à tous.", translation: "Good evening, everyone." },
  { key: "0:1", text: "Voici les titres.", translation: "Here are the headlines." },
  { key: "1:0", text: "La grève continue.", translation: "The strike goes on." },
  { key: "1:1", text: "Le gouvernement répond ce soir." },
];

test("current is newest final", () => {
  const { current } = teleprompterLines(cues, "");
  assert.equal(current?.text, "Le gouvernement répond ce soir.");
  assert.equal(current?.final, true);
  assert.equal(current?.opacity, 1);
  assert.equal(teleprompterLines([], "").current, null);
});

test("keeps two earlier lines with fading", () => {
  const { past } = teleprompterLines(cues, "");
  assert.deepEqual(past.map((l) => l.text), ["Voici les titres.", "La grève continue."]);
  // Older is fainter; every past line is fainter than the current one.
  assert.ok(past[0].opacity < past[1].opacity && past[1].opacity < 1 && past[0].opacity > 0);
  // A line keeps its step as it ages: the line just before the current one fades the same with fewer lines.
  const two = teleprompterLines(cues.slice(0, 2), "");
  assert.equal(two.past.length, 1);
  assert.equal(two.past[0].opacity, past[1].opacity);
  assert.equal(teleprompterLines(cues, "", 1).past.length, 1);
  assert.equal(teleprompterLines(cues, "", 0).past.length, 0);
});

test("preview is shown separately", () => {
  const view = teleprompterLines(cues, "  et   demain  ");
  assert.equal(view.preview, "et demain");
  assert.ok(![...view.past, view.current].some((l) => l?.text.includes("demain")));
  // Words that only repeat the sentence just finished aren't shown twice.
  assert.equal(teleprompterLines(cues, "Le gouvernement répond ce soir.").preview, "");
  assert.equal(teleprompterLines([], "premiers mots").preview, "premiers mots");
});

test("lines carry sentence keys", () => {
  const { past, current } = teleprompterLines(cues, "");
  assert.deepEqual([...past, current].map((l) => l?.key), ["0:1", "1:0", "1:1"]);
  assert.equal(past[0].translation, "Here are the headlines.");
  assert.equal(current?.translation, undefined);
});

test("newest cues are the article's last sentences, keyed block:sentence, with translations", () => {
  const article = { blocks: [{ type: "p", sentences: ["A.", "B."] }, { type: "p", sentences: ["C."] }] } as unknown as Article;
  assert.deepEqual(newestCues(article, { "B.": "b", "C.": "c" }, 2), [
    { key: "0:1", text: "B.", translation: "b" },
    { key: "1:0", text: "C.", translation: "c" },
  ]);
  assert.equal(newestCues(article, {}, 5).length, 3);
});

test("side by side from 900 px of content; on-video subtitles off there by default", () => {
  assert.equal(TELEPROMPTER_FROM, 900);
  assert.equal(DEFAULT_SETTINGS.tvSideSubtitles, false);
  assert.equal(DEFAULT_SETTINGS.tvSubtitles, true);
});

test("line ids are the text and its repeats from the end: the same as lines move up, distinct when repeated", () => {
  const before = teleprompterLines(cues.slice(0, 3), "");
  const after = teleprompterLines(cues, "");
  assert.equal(before.current?.id, after.past[1].id);
  assert.equal(before.past[1].id, after.past[0].id);
  const repeated = teleprompterLines([{ key: "0:0", text: "Oui." }, { key: "0:1", text: "Non." }, { key: "0:2", text: "Oui." }], "");
  assert.notEqual(repeated.past[0].id, repeated.current?.id);
});
