import { test } from "node:test";
import assert from "node:assert/strict";
import { sourcePage, type SourceFeed } from "../src/lib/source-page";
import { feedsToLoad, isStale, STALE_AFTER_MS } from "../src/lib/stories";
import type { Feed, FeedItem } from "../shared/types";

const NOW = Date.parse("2026-11-09T12:00:00Z");
const feed = (id: string, name: string): Feed => ({ id, name, source: "Le Monde", url: `https://example.test/${id}.xml`, homepage: "https://example.test/", lang: "fr" });
const item = (slug: string, hoursAgo: number, image = false): FeedItem => ({
  title: `Titre ${slug}`,
  link: `https://example.test/${slug}`,
  date: new Date(NOW - hoursAgo * 3_600_000).toUTCString(),
  description: "",
  imageUrl: image ? `https://img.example.test/${slug}.jpg` : "",
});
const loaded = (f: Feed, items: FeedItem[]): SourceFeed => ({ feed: f, state: { loading: false, items, fetchedAt: NOW } });
const links = (xs: { link: string }[]) => xs.map((x) => x.link.split("/").pop());

test("groups by section in followed order", () => {
  const page = sourcePage(
    [loaded(feed("une", "À la une"), [item("a", 1, true)]), loaded(feed("intl", "International"), [item("b", 2, true)]), loaded(feed("pol", "Politique"), [item("c", 3, true)])],
    NOW,
    13,
  );
  assert.deepEqual(page.sections.map((s) => s.feedId), ["une", "intl", "pol"]);
  assert.deepEqual(page.sections.map((s) => s.heading), [
    { kind: "named", name: "À la une" },
    { kind: "named", name: "International" },
    { kind: "named", name: "Politique" },
  ]);
});

test("dedupes across sections", () => {
  const page = sourcePage([loaded(feed("une", "À la une"), [item("a", 1), item("b", 2)]), loaded(feed("intl", "International"), [item("b", 2), item("c", 3)])], NOW, 13);
  const [une, intl] = page.sections;
  assert.deepEqual(links([une.lead!, ...une.items]), ["a", "b"]);
  // "b" was already on the page in the first section: the second keeps only what is new.
  assert.deepEqual(links([intl.lead!, ...intl.items]), ["c"]);
});

test("lead prefers newest with image", () => {
  const [s] = sourcePage([loaded(feed("une", "À la une"), [item("old-img", 5, true), item("newest", 1), item("new-img", 2, true)])], NOW, 13).sections;
  assert.equal(links([s.lead!])[0], "new-img");
  assert.deepEqual(links(s.items), ["newest", "old-img"]);
  // Nothing has an image: the newest story leads, as a headline.
  const [plain] = sourcePage([loaded(feed("une", "À la une"), [item("x", 3), item("y", 1)])], NOW, 13).sections;
  assert.equal(links([plain.lead!])[0], "y");
  assert.deepEqual(links(plain.items), ["x"]);
});

test("a story dated in the future never outranks today's news", () => {
  const [s] = sourcePage([loaded(feed("une", "À la une"), [item("future", -48, true), item("now", 0.5, true)])], NOW, 13).sections;
  assert.ok(s.lead!.time <= NOW);
  assert.ok(s.items.every((x) => x.time <= NOW));
});

test("single feed is Latest", () => {
  const page = sourcePage([loaded(feed("aj", "الأخبار"), [item("a", 1)])], NOW, 1);
  assert.equal(page.sections.length, 1);
  assert.deepEqual(page.sections[0].heading, { kind: "latest" });
});

test("one followed section of a source that offers more keeps its name", () => {
  const offersMany = sourcePage([loaded(feed("all", "Tous les articles"), [item("a", 1)])], NOW, 12);
  assert.deepEqual(offersMany.sections[0].heading, { kind: "named", name: "Tous les articles" });
  // Not known yet (the catalogue is still being read): the section's own name.
  const unknown = sourcePage([loaded(feed("aj", "الأخبار"), [item("a", 1)])], NOW, undefined);
  assert.deepEqual(unknown.sections[0].heading, { kind: "named", name: "الأخبار" });
});

test("no followed section gives an empty page model, which the page explains", () => {
  assert.deepEqual(sourcePage([], NOW, 13), { sections: [] });
});

test("a section waits for the ones above it, so nothing jumps or moves to another section", () => {
  const page = sourcePage(
    [{ feed: feed("une", "À la une"), state: { loading: true, items: [] } }, loaded(feed("intl", "International"), [item("b", 2, true)])],
    NOW,
    13,
  );
  assert.deepEqual(page.sections.map((s) => s.status), ["loading", "loading"]);
  assert.equal(page.sections[1].lead, null);
  // A failed section above doesn't hold the rest.
  const failed = sourcePage([{ feed: feed("une", "À la une"), state: { loading: false, items: [], error: "x", fetchedAt: NOW } }, loaded(feed("intl", "International"), [item("b", 2)])], NOW, 13);
  assert.equal(failed.sections[1].status, "ready");
});

test("a feed is stale after fifteen minutes; one loading or never fetched is not stale but is fetched", () => {
  assert.equal(STALE_AFTER_MS, 15 * 60_000);
  assert.equal(isStale({ loading: false, items: [], fetchedAt: NOW - 14 * 60_000 }, NOW), false);
  assert.equal(isStale({ loading: false, items: [], fetchedAt: NOW - 16 * 60_000 }, NOW), true);
  assert.equal(isStale({ loading: true, items: [], fetchedAt: NOW - 60 * 60_000 }, NOW), false);
  const a = feed("a", "A"), b = feed("b", "B"), c = feed("c", "C"), d = feed("d", "D");
  const states = {
    a: { loading: false, items: [], fetchedAt: NOW - 20 * 60_000 },
    b: { loading: false, items: [], fetchedAt: NOW - 60_000 },
    c: { loading: true, items: [] },
  };
  assert.deepEqual(feedsToLoad([a, b, c, d], states, NOW), ["a", "d"]);
});

test("failed feed yields an error section, not an empty page", () => {
  const page = sourcePage(
    [{ feed: feed("une", "À la une"), state: { loading: false, items: [], error: "Feed returned HTTP 503." } }, loaded(feed("intl", "International"), [item("b", 2)])],
    NOW,
    13,
  );
  assert.equal(page.sections.length, 2);
  assert.equal(page.sections[0].status, "failed");
  assert.equal(page.sections[0].error, "Feed returned HTTP 503.");
  assert.equal(page.sections[0].lead, null);
  assert.equal(page.sections[1].status, "ready");
  // The only section failing still leaves a section to show its error in.
  const alone = sourcePage([{ feed: feed("aj", "الأخبار"), state: { loading: false, items: [], error: "offline" } }], NOW, 13);
  assert.equal(alone.sections.length, 1);
  assert.equal(alone.sections[0].status, "failed");
});

test("a section not fetched yet, or fetching with nothing yet, is loading; a refresh keeps its stories", () => {
  const page = sourcePage(
    [{ feed: feed("pol", "Politique"), state: { loading: true, items: [item("c", 1)] } }, { feed: feed("une", "À la une"), state: undefined }, { feed: feed("intl", "International"), state: { loading: true, items: [] } }],
    NOW,
    13,
  );
  assert.deepEqual(page.sections.map((s) => s.status), ["ready", "loading", "loading"]);
  // A later fetch that failed but kept what it had shows those stories.
  const kept = sourcePage([{ feed: feed("une", "À la une"), state: { loading: false, items: [item("a", 1)], error: "offline" } }], NOW, 13);
  assert.equal(kept.sections[0].status, "ready");
});

test("stories carry their section's language and source", () => {
  const [s] = sourcePage([loaded(feed("une", "À la une"), [item("a", 1, true)])], NOW, 13).sections;
  assert.equal(s.lang, "fr");
  assert.equal(s.lead!.lang, "fr");
  assert.equal(s.lead!.source, "Le Monde");
});
