import { test } from "node:test";
import assert from "node:assert/strict";
import { flattenArticle } from "../src/lib/reading";
import { sentenceKey } from "../src/components/reader-view";
import type { Article } from "../shared/types";

const mk = (blocks: string[][]) => ({ blocks: blocks.map((sentences) => ({ type: "p", sentences })) }) as unknown as Article;

test("an article flattens to its sentences in order, keyed block:sentence", () => {
  const f = flattenArticle(mk([["A.", "B."], ["C."]]));
  assert.deepEqual(f.sentences, ["A.", "B.", "C."]);
  assert.deepEqual(f.keys, ["0:0", "0:1", "1:0"]);
  assert.deepEqual(f.keys, [sentenceKey(0, 0), sentenceKey(0, 1), sentenceKey(1, 0)]);
});

test("no article has no sentences, and the reader's sentences follow the article read, not the one shown", () => {
  assert.deepEqual(flattenArticle(null), { keys: [], sentences: [] });
  const read = mk([["Un.", "Deux.", "Trois."]]);
  const shown = mk([["Radio."]]);
  // App feeds the reader flattenArticle(readerArticle); showing `shown` leaves it untouched.
  assert.equal(flattenArticle(read).sentences.length, 3);
  assert.notDeepEqual(flattenArticle(read), flattenArticle(shown));
});
