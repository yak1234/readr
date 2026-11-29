import { test } from "node:test";
import assert from "node:assert/strict";
import type { Article } from "../shared/types";
import { createArticleCache } from "../src/lib/article-cache";

const article = (id: string, title = id) => ({ id, title }) as Article;

test("the cache keeps the most recently opened articles, a newer copy replacing the older", () => {
  const cache = createArticleCache(2);
  let changes = 0;
  cache.subscribe(() => changes++);
  cache.remember(article("a"));
  cache.remember(article("b"));
  cache.remember(article("a", "a, favourite"));
  assert.equal(cache.get("a")?.title, "a, favourite");
  cache.remember(article("c"));
  assert.equal(cache.get("b"), undefined); // the least recently opened went first
  assert.ok(cache.get("a") && cache.get("c"));
  assert.equal(changes, 4);
});

test("a deleted article is forgotten", () => {
  const cache = createArticleCache();
  cache.remember(article("a"));
  cache.forget("a");
  assert.equal(cache.get("a"), undefined);
  cache.forget("never-there"); // nothing to do
});
