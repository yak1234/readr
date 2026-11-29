import { test } from "node:test";
import assert from "node:assert/strict";
import { sentenceSound, wordSound } from "../src/lib/card-sounds";

const sentence = "Les archives sont ouvertes au public.";

test("a card's word is said by Magpie in the card's language", () => {
  assert.deepEqual(wordSound({ form: "mettre en cause", lang: "fr" }), { kind: "speech", text: "mettre en cause", lang: "fr" });
  assert.deepEqual(wordSound({ form: "الوزير", lang: "ar" }), { kind: "speech", text: "الوزير", lang: "ar" });
});

test("a sentence heard on radio or TV plays its clip; a read one is read aloud", () => {
  const clip = new Uint8Array([1, 2, 3]);
  assert.deepEqual(sentenceSound({ lang: "fr" }, { sentence, clip }), { kind: "clip", bytes: clip });
  assert.deepEqual(sentenceSound({ lang: "fr" }, { sentence, clip: null }), { kind: "speech", text: sentence, lang: "fr" });
  assert.deepEqual(sentenceSound({ lang: "fr" }, { sentence, clip: new Uint8Array() }), { kind: "speech", text: sentence, lang: "fr" });
});

test("a language Magpie can't speak has no speech, but a clip still plays", () => {
  assert.equal(wordSound({ form: "東京", lang: "ja" }), null);
  assert.equal(sentenceSound({ lang: "ja" }, { sentence: "東京に行きます。", clip: null }), null);
  const clip = new Uint8Array([1]);
  assert.deepEqual(sentenceSound({ lang: "ja" }, { sentence: "東京に行きます。", clip }), { kind: "clip", bytes: clip });
});

test("nothing to say says nothing", () => {
  assert.equal(wordSound({ form: "  ", lang: "fr" }), null);
  assert.equal(sentenceSound({ lang: "fr" }, { sentence: " ", clip: null }), null);
});
