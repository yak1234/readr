import { test } from "node:test";
import assert from "node:assert/strict";
import { nowPlaying, playingFields, ARTICLE_SENTENCES, type NowPlayingReader, type NowPlayingRadio } from "../shared/floating";
import type { Article } from "../shared/types";

const radioArticle = {
  title: "franceinfo", source: "franceinfo", language: "fr", url: "http://radio/fi",
  blocks: [{ type: "p", sentences: ["R1.", "R2."] }, { type: "p", sentences: ["R3."] }],
} as unknown as Article;
const radio = (over: Partial<NowPlayingRadio> = {}): NowPlayingRadio => ({ article: radioArticle, playing: false, failed: false, ...over });

const texts = ["A.", "B.", "C.", "D.", "E.", "F."];
const keys = ["0:0", "0:1", "1:0", "1:1", "1:2", "2:0"];
const reader = (over: Partial<NowPlayingReader> = {}): NowPlayingReader => ({
  active: true, article: { id: "a1", title: "Une histoire", source: "Le Monde", language: "fr", url: "http://x/a" },
  playing: true, index: 1, keys, sentences: texts, ...over,
});
const idle = reader({ active: false });

test("nothing selected and nothing read gives nothing", () => {
  assert.equal(nowPlaying({ article: null, playing: false, failed: false }, idle), null);
  assert.equal(nowPlaying({ article: null, playing: false, failed: false }, reader({ article: null })), null);
});

test("a playing station is what is playing, with its newest sentences", () => {
  const n = nowPlaying(radio({ playing: true }), idle)!;
  assert.equal(n.kind, "radio");
  assert.equal(n.title, "franceinfo");
  assert.equal(n.playing, true);
  assert.deepEqual(n.sentences, [{ key: "0:0", text: "R1." }, { key: "0:1", text: "R2." }, { key: "1:0", text: "R3." }]);
  assert.equal(n.index, undefined);
  assert.equal(n.id, radioArticle.id, "a card's example names the station");
});

test("a read-aloud session is what is playing: the spoken sentence and the next few, with its place", () => {
  const n = nowPlaying(radio(), reader())!;
  assert.deepEqual({ kind: n.kind, id: n.id, title: n.title, source: n.source, language: n.language, url: n.url, playing: n.playing, index: n.index, total: n.total }, {
    kind: "article", id: "a1", title: "Une histoire", source: "Le Monde", language: "fr", url: "http://x/a", playing: true, index: 1, total: 6,
  });
  assert.equal(n.sentences.length, ARTICLE_SENTENCES);
  assert.deepEqual(n.sentences[0], { key: "0:1", text: "B." });
  assert.deepEqual(n.sentences.map((s) => s.text), ["B.", "C.", "D.", "E."]);
});

test("near the end the window just gets shorter", () => {
  assert.deepEqual(nowPlaying(radio(), reader({ index: 5 }))!.sentences, [{ key: "2:0", text: "F." }]);
});

test("a paused read-aloud still owns the window (it was started after the station last played)", () => {
  assert.equal(nowPlaying(radio(), reader({ playing: false }))!.kind, "article");
  assert.equal(nowPlaying(radio(), reader({ playing: false }))!.playing, false);
});

test("a station with no read-aloud session shows even when paused or failed", () => {
  assert.equal(nowPlaying(radio({ failed: true }), idle)!.kind, "radio");
  assert.equal(nowPlaying(radio({ failed: true }), idle)!.failed, true);
});

test("read-aloud wins over a paused station, never the reverse", () => {
  assert.equal(nowPlaying(radio({ playing: false }), reader())!.kind, "article");
  // Resuming the station ends the read-aloud session (the app drops it), leaving only the station.
  assert.equal(nowPlaying(radio({ playing: true }), idle)!.kind, "radio");
});

test("the snapshot says what is playing, and nothing playing is kind null", () => {
  assert.deepEqual(playingFields(nowPlaying(radio(), reader()), "en"), {
    kind: "article", id: "a1", title: "Une histoire", source: "Le Monde", language: "fr", url: "http://x/a", target: "en", playing: true, failed: false,
    sentences: [{ key: "0:1", text: "B." }, { key: "1:0", text: "C." }, { key: "1:1", text: "D." }, { key: "1:2", text: "E." }], index: 1, total: 6,
  });
  const r = playingFields(nowPlaying(radio({ playing: true }), idle), "ar");
  assert.equal(r.kind, "radio");
  assert.equal(r.target, "ar");
  assert.equal(r.index, undefined);
  assert.equal(playingFields(null, "en").kind, null);
  assert.deepEqual(playingFields(null, "en").sentences, []);
});
