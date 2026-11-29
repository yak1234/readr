import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRouter } from "react-router";
import { paths, pageAt, sidebarSelection, sourceIdOf, sourceNameOf, liveKindOf, LIST_NAMES } from "../src/shell/routes";
import { START, nextPosition, canGoBack, canGoForward, trackHistory } from "../src/shell/history";
import { navigator } from "../src/shell/navigator";
import { afterOpen, reopenSelected } from "../src/shell/open-decision";

test("route helpers build the right paths", () => {
  assert.equal(paths.home(), "/home");
  assert.equal(paths.review(), "/review");
  assert.equal(paths.cards(), "/cards");
  assert.equal(paths.list("favorites"), "/list/favorites");
  assert.equal(paths.source("lemonde"), "/source/lemonde");
  assert.equal(paths.source("lemonde", "lemonde-une"), "/source/lemonde?section=lemonde-une");
  assert.equal(paths.article("a/b c"), "/article/a%2Fb%20c");
  assert.equal(paths.live("radio", "radio-franceinfo"), "/live/radio/radio-franceinfo");
  assert.equal(paths.live("tv", "france24-fr"), "/live/tv/france24-fr");
  assert.equal(paths.past("s1"), "/past/s1");
  assert.equal(paths.past("s1", "sent-9"), "/past/s1?sentence=sent-9");
  assert.equal(paths.past("s1", undefined, "https://x.test/live.mp3"), "/past/s1?url=https%3A%2F%2Fx.test%2Flive.mp3");
  assert.equal(paths.find("radio", "ar"), "/find/radio?lang=ar");
  assert.equal(paths.open("https://www.lemonde.fr/a.html?x=1"), "/open?url=https%3A%2F%2Fwww.lemonde.fr%2Fa.html%3Fx%3D1");
  assert.deepEqual([...LIST_NAMES], ["reading-list", "favorites", "archive"]);
});

test("a location reads back as its page, ids decoded", () => {
  assert.deepEqual(pageAt(paths.article("a/b c")), { page: "article", articleId: "a/b c" });
  assert.deepEqual(pageAt(paths.live("tv", "x y")), { page: "live", kind: "tv", id: "x y" });
  assert.deepEqual(pageAt(paths.past("s1", "sent-9")), { page: "past", sessionId: "s1", sentenceId: "sent-9", url: undefined });
  assert.deepEqual(pageAt(paths.source("lemonde", "lemonde-une")), { page: "source", sourceId: "lemonde", section: "lemonde-une" });
  assert.deepEqual(pageAt(paths.list("archive")), { page: "list", name: "archive" });
  assert.deepEqual(pageAt(paths.find("tv", "fr")), { page: "find", kind: "tv", lang: "fr" });
  assert.deepEqual(pageAt(paths.open("https://a.test/b")), { page: "open", url: "https://a.test/b" });
  assert.deepEqual(pageAt("/home"), { page: "home" });
  // Anything else is no page (the router sends it home).
  assert.equal(pageAt("/list/nonsense"), null);
  assert.equal(pageAt("/live/podcast/x"), null);
  assert.equal(pageAt("/elsewhere"), null);
});

test("the sidebar row a page selects", () => {
  assert.equal(sidebarSelection(pageAt("/home")), "home");
  assert.equal(sidebarSelection(pageAt("/review")), "review");
  assert.equal(sidebarSelection(pageAt(paths.list("favorites"))), "favorites");
  assert.equal(sidebarSelection(pageAt(paths.source("lemonde", "lemonde-une"))), "feed:lemonde-une");
  assert.equal(sidebarSelection(pageAt(paths.find("radio", "fr"))), "radio-finder");
  assert.equal(sidebarSelection(pageAt(paths.find("tv", "fr"))), "tv-finder");
  assert.equal(sidebarSelection(pageAt(paths.article("x"))), null);
  assert.equal(sidebarSelection(null), null);
});

test("back and forward availability follows history index", () => {
  let p = START;
  assert.equal(canGoBack(p), false);
  assert.equal(canGoForward(p), false);
  p = nextPosition(p, "PUSH", "a");
  p = nextPosition(p, "PUSH", "b");
  assert.deepEqual([canGoBack(p), canGoForward(p)], [true, false]);
  p = nextPosition(p, "POP", "a");
  assert.deepEqual([canGoBack(p), canGoForward(p)], [true, true]);
  p = nextPosition(p, "POP", START.keys[0]);
  assert.deepEqual([canGoBack(p), canGoForward(p)], [false, true]);
  // Going somewhere new from the middle drops what was ahead.
  p = nextPosition(p, "PUSH", "c");
  assert.deepEqual(p.keys, [START.keys[0], "c"]);
  assert.deepEqual([canGoBack(p), canGoForward(p)], [true, false]);
  // Replacing keeps the place in history.
  p = nextPosition(p, "REPLACE", "d");
  assert.deepEqual([p.keys, p.index], [[START.keys[0], "d"], 1]);
  // A pop to an unknown entry changes nothing.
  assert.equal(nextPosition(p, "POP", "zzz"), p);
});

test("the tracker follows a real memory router", async () => {
  const router = createMemoryRouter([{ path: "*", element: null }], { initialEntries: ["/home"] });
  const position = trackHistory(router);
  assert.equal(canGoBack(position.get()), false);
  await router.navigate("/cards");
  await router.navigate("/article/x");
  assert.deepEqual([canGoBack(position.get()), canGoForward(position.get())], [true, false]);
  await router.navigate(-1);
  assert.equal(router.state.location.pathname, "/cards");
  assert.deepEqual([canGoBack(position.get()), canGoForward(position.get())], [true, true]);
  await router.navigate(-1);
  assert.deepEqual([canGoBack(position.get()), canGoForward(position.get())], [false, true]);
  await router.navigate(1);
  await router.navigate("/review", { replace: true });
  assert.deepEqual([canGoBack(position.get()), canGoForward(position.get())], [true, true]);
  router.dispose();
});

test("a source is addressed by its site's id, or by name when it has no site", () => {
  const sites = [{ id: "lemonde", name: "Le Monde" }];
  assert.equal(sourceIdOf("Le Monde", sites), "lemonde");
  assert.equal(sourceIdOf("franceinfo", sites), "franceinfo");
  assert.equal(sourceNameOf("lemonde", sites), "Le Monde");
  assert.equal(sourceNameOf("franceinfo", sites), "franceinfo");
});

test("going to the page already showing replaces it: Home, Home, then Back has nowhere to go", async () => {
  const router = createMemoryRouter([{ path: "*", element: null }], { initialEntries: ["/home"] });
  const position = trackHistory(router);
  const go = navigator((to, o) => void router.navigate(to, o), () => router.state.location);
  go.toHome();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(canGoBack(position.get()), false);
  go.toArticle("a");
  await new Promise((r) => setTimeout(r, 0));
  go.toArticle("a");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(position.get().keys.length, 2);
  go.toOpen("https://a.test/x");
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(router.state.location.pathname + router.state.location.search, paths.open("https://a.test/x"));
  assert.equal(position.get().keys.length, 3);
  router.dispose();
});

test("what an opened address becomes: first visit plays or reads; coming back never starts anything", () => {
  assert.equal(afterOpen({ live: true, returning: false, selected: false }), "play");
  assert.equal(afterOpen({ live: true, returning: true, selected: true }), "show-live");
  assert.equal(afterOpen({ live: true, returning: true, selected: false }), "not-playing");
  assert.equal(afterOpen({ live: false, returning: false, selected: false }), "read");
  assert.equal(afterOpen({ live: false, returning: true, selected: false }), "show");
});

test("choosing the station already selected: a failed stream starts again, anything else just shows its transcript", () => {
  assert.equal(reopenSelected({ playing: false, failed: true }), "restart");
  assert.equal(reopenSelected({ playing: true, failed: false }), "show");
  // Paused by choice, or still connecting: not an error.
  assert.equal(reopenSelected({ playing: false, failed: false }), "show");
});

test("a live article's page kind: a channel is tv, anything else live is radio", () => {
  assert.equal(liveKindOf({ kind: "tv" }), "tv");
  assert.equal(liveKindOf({ kind: "radio" }), "radio");
  assert.equal(liveKindOf({}), "radio");
});
