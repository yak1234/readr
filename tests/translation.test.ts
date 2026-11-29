import assert from "node:assert/strict";
import { test } from "node:test";
import { appendHistory, contextFor, translationsFor, usableTranslations } from "../shared/translation";

test("context is up to three previous sentences, oldest first", () => {
  assert.deepEqual(contextFor(["a", "b", "c", "d", "e"], 4), ["b", "c", "d"]);
  assert.deepEqual(contextFor(["a", "b"], 0), []);
});

test("old quickmt translations are ignored; per-target maps are used", () => {
  const a = { translations: { "Bonjour.": "Hello (quickmt)." }, translationsTo: { de: { "Bonjour.": "Hallo." } } } as any;
  assert.deepEqual(translationsFor(a, "en"), {});
  assert.deepEqual(translationsFor(a, "de"), { "Bonjour.": "Hallo." });
});

test("a lone new live sentence gets the earlier transcript as context", () => {
  let h = appendHistory([], ["a", "b", "c"]);
  h = appendHistory(h, ["d"]);
  assert.deepEqual(contextFor(h, h.indexOf("d")), ["a", "b", "c"]);
  assert.deepEqual(appendHistory(h, ["d", "a"]), ["a", "b", "c", "d"]);
  assert.equal(appendHistory(["x", "y", "z"], ["w"], 3).join(), "y,z,w");
});

test("empty or missing translator output is not kept", () => {
  assert.deepEqual(usableTranslations(["a", "b", "c"], ["A", ""]), { a: "A" });
});

import { withoutBlanks } from "../shared/translation";

test("blank translations are not merged as done, so they are retried", () => {
  assert.deepEqual(withoutBlanks({ a: "Hello", b: "", c: "  " }), { a: "Hello" });
});

import { translationPlan } from "../shared/translation";

test("same language is blocked (with a note); other supported pairs translate both ways", () => {
  assert.equal(translationPlan("en", "en", true), "same");
  assert.equal(translationPlan("en", "en", false), "same");
  assert.equal(translationPlan("sw", "en", false), "unsupported");
  assert.equal(translationPlan("fr", "en", true), "ok");
  assert.equal(translationPlan("ar", "en", true), "ok");
  assert.equal(translationPlan("en", "ar", true), "ok");
});
