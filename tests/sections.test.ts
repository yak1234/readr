import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module from "node:module";
import { discoverSections, builtInSections, activeFeeds, sectionsFor } from "../electron/sections";
import { SITES, FEEDS } from "../electron/sites";
import type { Section } from "../shared/types";

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "readr-sections-"));
const load = (Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown })._load;
(Module as unknown as { _load: typeof load })._load = function (request, ...rest) {
  if (request === "electron") return { app: { getPath: () => userData } };
  return load.call(this, request, ...rest);
};
const store = require("../electron/store") as typeof import("../electron/store");

const HTML = `<html><head>
  <link rel="alternate" type="application/rss+xml" title="À la une" href="/rss/une.xml">
  <link rel="alternate" type="application/atom+xml" title="Culture &amp; idées" href="https://example.org/culture.atom">
  <link rel="alternate" type="application/rss+xml" title="Doublon" href="/rss/une.xml">
  <link rel="alternate" hreflang="en" href="/en/">
  <link href='/sport.xml' title='Sport' type='application/rss+xml' rel='alternate'>
</head></html>`;

test("discoverSections finds alternate RSS links, resolves them, dedupes and names them from title", () => {
  const found = discoverSections(HTML, "https://example.org/");
  assert.deepEqual(found.map((s) => [s.name, s.url]), [
    ["À la une", "https://example.org/rss/une.xml"],
    ["Culture & idées", "https://example.org/culture.atom"],
    ["Sport", "https://example.org/sport.xml"],
  ]);
});

test("Le Monde's built-in list has the main rubriques with absolute feed URLs", () => {
  const names = builtInSections("lemonde").map((s) => s.name);
  for (const n of ["International", "Politique", "Économie", "Culture", "Sport", "Idées", "Sciences"]) assert.ok(names.includes(n), n);
  assert.ok(builtInSections("lemonde").every((s) => /^https:\/\/www\.lemonde\.fr\/.+\.xml$/.test(s.url)));
  assert.ok(builtInSections("courrier").length > 1);
});

test("getFollowed is null for a never-configured source and an empty list is respected", async () => {
  assert.equal(store.getFollowed("lemonde"), null);
  store.setFollowed("lemonde", ["lemonde-culture"]);
  assert.deepEqual(store.getFollowed("lemonde"), ["lemonde-culture"]);
  store.setFollowed("lemonde", []);
  assert.deepEqual(store.getFollowed("lemonde"), []);
});

test("never-configured sources keep today's default feeds; followed ones follow picker order", () => {
  const cache: Record<string, Section[]> = {};
  const none = () => null;
  assert.deepEqual(activeFeeds(SITES, FEEDS, [], none, cache), FEEDS);
  const followed = (id: string) => (id === "lemonde" ? ["lemonde-culture", "lemonde-une"] : null);
  const feeds = activeFeeds(SITES, FEEDS, [], followed, cache);
  assert.deepEqual(feeds.filter((f) => f.source === "Le Monde").map((f) => f.id), ["lemonde-une", "lemonde-culture"]);
  assert.equal(feeds.find((f) => f.id === "lemonde-culture")?.url, "https://www.lemonde.fr/culture/rss_full.xml");
  assert.equal(feeds.filter((f) => f.source === "Courrier International").length, 1);
  const empty = activeFeeds(SITES, FEEDS, [], (id) => (id === "lemonde" ? [] : null), cache);
  assert.ok(!empty.some((f) => f.source === "Le Monde"));
});

test("a followed source with nothing found falls back to the homepage", async () => {
  const user = [{ id: "src-x", name: "X", lang: "fr" as const, homepage: "https://x.example/", hosts: ["x.example"], feeds: [{ name: "À la une", url: "" }] }];
  const r = await sectionsFor("src-x", { user, cache: {}, saveCache: () => undefined, discover: async () => [] });
  assert.deepEqual(r.map((s) => s.id), ["src-x-0"]);
  const feeds = activeFeeds(SITES, FEEDS, user, () => null, {});
  assert.equal(feeds.find((f) => f.id === "src-x-0")?.fromHomepage, true);
});

import { selectionToSave } from "../shared/section-choice";

test("an empty or failed section list never saves a choice", () => {
  assert.equal(selectionToSave([], []), null);
  assert.deepEqual(selectionToSave([{ id: "a" }, { id: "b" }, { id: "c" }], ["c", "a"]), ["a", "c"]);
  assert.deepEqual(selectionToSave([{ id: "a" }], []), []); // a real list with nothing ticked is respected
});

test("followed discovered sections resolve from their saved copy when the discovery cache is empty", () => {
  const user = [{ id: "src-x", name: "X", lang: "fr" as const, homepage: "https://x.example/", hosts: ["x.example"], feeds: [{ name: "À la une", url: "" }] }];
  const saved: Section[] = [{ id: "src-x-s-abc", name: "Sport", url: "https://x.example/sport.xml" }];
  const feeds = activeFeeds(SITES, FEEDS, user, (id) => (id === "src-x" ? ["src-x-s-abc"] : null), { "src-x": saved });
  assert.deepEqual(feeds.filter((f) => f.source === "X").map((f) => [f.id, f.url]), [["src-x-s-abc", "https://x.example/sport.xml"]]);
});

test("followed ids that resolve to nothing fall back to the defaults", () => {
  const user = [{ id: "src-x", name: "X", lang: "fr" as const, homepage: "https://x.example/", hosts: ["x.example"], feeds: [{ name: "À la une", url: "" }] }];
  const feeds = activeFeeds(SITES, FEEDS, user, (id) => (id === "src-x" ? ["src-x-s-gone"] : null), {});
  assert.deepEqual(feeds.filter((f) => f.source === "X").map((f) => f.id), ["src-x-0"]);
});

test("setFollowed keeps the followed section objects beside the ids", () => {
  const s = { id: "src-y-s-1", name: "Sport", url: "https://y.example/s.xml" };
  store.setFollowed("src-y", ["src-y-s-1"], [s, { id: "other", name: "O", url: "u" }]);
  assert.deepEqual(store.getFollowedSections()["src-y"], [s]);
});

test("discoverSections drops feed links that are not http(s)", () => {
  const html = `<link rel="alternate" type="application/rss+xml" href="file:///etc/passwd">
    <link rel="alternate" type="application/rss+xml" href="javascript:alert(1)">
    <link rel="alternate" type="application/rss+xml" href="/ok.xml">`;
  assert.deepEqual(discoverSections(html, "https://example.org/").map((s) => s.url), ["https://example.org/ok.xml"]);
});
