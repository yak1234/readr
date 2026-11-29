import { test } from "node:test";
import assert from "node:assert/strict";
import { splitSentences, tokenize, tokenizeWithOffsets } from "../shared/segment";

test("splits ordinary French sentences", () => {
  const s = splitSentences("Le gouvernement a annoncé un plan. Les syndicats sont sceptiques ! Que va-t-il se passer ?");
  assert.deepEqual(s, ["Le gouvernement a annoncé un plan.", "Les syndicats sont sceptiques !", "Que va-t-il se passer ?"]);
});

test("does not split after titles and initials", () => {
  const s = splitSentences("M. Macron a reçu Mme Dupont à l'Élysée. Selon J. K. Rowling, rien ne change.");
  assert.deepEqual(s, ["M. Macron a reçu Mme Dupont à l'Élysée.", "Selon J. K. Rowling, rien ne change."]);
});

test("keeps closing guillemets with their sentence", () => {
  const s = splitSentences("« C'est inacceptable », a-t-il déclaré. Le débat continue.");
  assert.equal(s.length, 2);
  assert.ok(s[0].startsWith("« C'est inacceptable »"));
});

test("tokenize separates elisions so each word is clickable", () => {
  const words = tokenize("L'économie s'est redressée aujourd'hui, jusqu'à présent.").filter((t) => t.isWord).map((t) => t.text);
  assert.deepEqual(words, ["L'", "économie", "s'", "est", "redressée", "aujourd'hui", "jusqu'", "à", "présent"]);
});

test("tokenize keeps hyphenated words and treats numbers as non-words", () => {
  const toks = tokenize("Va-t-il payer 3,5 milliards ?");
  assert.deepEqual(toks.filter((t) => t.isWord).map((t) => t.text), ["Va-t-il", "payer", "milliards"]);
  assert.equal(toks.map((t) => t.text).join(""), "Va-t-il payer 3,5 milliards ?");
});

test("a closing guillemet stays with its sentence", () => {
  assert.deepEqual(splitSentences("Il a dit : « Non. » La veille, elle partait.", "fr"),
    ["Il a dit : « Non. »", "La veille, elle partait."]);
});

test("tokenizeWithOffsets gives each token's UTF-16 start in the sentence", () => {
  const s = "😀 L'économie, 2026.";
  const toks = tokenizeWithOffsets(s);
  assert.deepEqual(toks.map((t) => t.text), tokenize(s).map((t) => t.text));
  for (const t of toks) assert.equal(s.slice(t.start, t.start + t.text.length), t.text);
});
