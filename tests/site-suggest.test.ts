import { test } from "node:test";
import assert from "node:assert/strict";
import { QUESTION, classifyNew, isSensitive, kindOf, parseAnswer, parseHomepage, preTick, stateFor, suggestRows } from "../shared/site-kinds";

test("preTick: news plus media of 0.6 or more", () => {
  assert.equal(preTick({ news: 0.4, media: 0.3 }), true);
  assert.equal(preTick({ finance: 0.98, news: 0.01 }), false);
  assert.equal(preTick({ news: 0.59 }), false);
  assert.equal(preTick(undefined), false);
});

test("kindOf is the most probable kind; finance, gov_health and work are sensitive", () => {
  assert.equal(kindOf({ news: 0.2, finance: 0.7 }), "finance");
  assert.equal(kindOf(undefined), undefined);
  assert.deepEqual(["finance", "gov_health", "work", "news", "media", "shopping", "social"].map((k) => isSensitive(k as never)), [true, true, true, false, false, false, false]);
});

test("the question carries the brief's wording", () => {
  assert.equal(QUESTION.instructions, "What kind of website is this?");
  assert.deepEqual(Object.keys(QUESTION.criteria), ["news", "media", "finance", "shopping", "social", "work", "gov_health"]);
});

test("model input is website, title and description only (no cookie names)", () => {
  assert.equal(stateFor("lemonde.fr", { title: "Le Monde", description: "Actualités" }), "Website: https://www.lemonde.fr/ — Le Monde — Actualités");
  assert.equal(stateFor("x.fr", { title: "", description: "" }), "Website: https://www.x.fr/");
});

test("parseAnswer reads probabilities and rejects junk", () => {
  assert.deepEqual(parseAnswer({ answers: { kind: { choice: "news", probabilities: { news: 0.9, media: 0.1 } } } }), { news: 0.9, media: 0.1 });
  assert.equal(parseAnswer({ answers: {} }), null);
  assert.equal(parseAnswer("nope"), null);
});

test("parseHomepage reads title and meta description (either attribute order)", () => {
  const html = `<html><head><title> Le Monde &amp; co </title><meta content="Le journal du soir" name="description"></head></html>`;
  assert.deepEqual(parseHomepage(html), { title: "Le Monde & co", description: "Le journal du soir" });
  assert.deepEqual(parseHomepage("<p>nothing</p>"), { title: "", description: "" });
});

const sites = [{ site: "lemonde.fr", cookies: 9 }, { site: "bnpparibas.net", cookies: 5 }, { site: "deezer.com", cookies: 4 }, { site: "shop.fr", cookies: 3 }];

test("rows: sources, catalogue and stations are ticked even when the model says other", () => {
  const rows = suggestRows(sites, { always: ["lemonde.fr"], chosen: [], classes: { "lemonde.fr": { probs: { finance: 0.99 } } } });
  assert.equal(rows.find((r) => r.site === "lemonde.fr")!.tick, true);
  assert.equal(rows.find((r) => r.site === "lemonde.fr")!.sensitive, true);
});

test("rows: model news/media is pre-ticked, finance is not, unknown is not, chosen stays ticked", () => {
  const classes = { "deezer.com": { probs: { media: 0.9 } }, "bnpparibas.net": { probs: { finance: 0.95 } } };
  const rows = suggestRows(sites, { always: [], chosen: ["shop.fr"], classes });
  const tick = Object.fromEntries(rows.map((r) => [r.site, r.tick]));
  assert.deepEqual(tick, { "lemonde.fr": false, "bnpparibas.net": false, "deezer.com": true, "shop.fr": true });
  assert.equal(rows.find((r) => r.site === "bnpparibas.net")!.sensitive, true);
  assert.equal(rows.find((r) => r.site === "deezer.com")!.kind, "media");
});

test("classifyNew classifies only uncached sites, caches them, and survives failures", async () => {
  const asked: string[] = [];
  const out = await classifyNew(["a.fr", "b.fr", "c.fr"], { "a.fr": { probs: { news: 1 } } }, {
    fetchInfo: async (s) => { if (s === "c.fr") throw new Error("down"); return { title: `T ${s}`, description: "" }; },
    classify: async (state) => { asked.push(state); return state.includes("b.fr") ? { news: 0.8 } : null; },
  });
  assert.deepEqual(Object.keys(out), ["b.fr"]);
  assert.equal(asked.length, 2); // c.fr still classified (title-less), a.fr skipped
  assert.ok(asked.some((s) => s === "Website: https://www.c.fr/"));
});

test("classifyNew with no model returns nothing and never fetches", async () => {
  let fetched = 0;
  const out = await classifyNew(["a.fr"], {}, { available: async () => false, fetchInfo: async () => (fetched++, { title: "", description: "" }), classify: async () => ({ news: 1 }) });
  assert.deepEqual(out, {});
  assert.equal(fetched, 0);
});
