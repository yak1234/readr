import { test } from "node:test";
import assert from "node:assert/strict";
import { homepageItems, parseFeed } from "../electron/feeds";
import { detectLanguage, mergeSources, sourceIdFor } from "../electron/sources";
import { SITES, FEEDS, siteForUrl } from "../electron/sites";

const HOMEPAGE = `<html><body>
  <nav><a href="/politique">Politique</a><a href="/tag/liban">Liban</a><a href="/auteur/jean">Jean</a></nav>
  <a href="https://www.lorientlejour.com/article/1459876/le-parlement-vote-le-budget.html"><img src="/img/a.jpg">Le Parlement vote le budget 2027 après des semaines de débat</a>
  <a href="/article/1459877/beyrouth-la-nuit.html">Beyrouth, la nuit : reportage dans les rues de la capitale</a>
  <a href="/article/1459877/beyrouth-la-nuit.html">Beyrouth, la nuit : reportage dans les rues de la capitale</a>
  <a href="https://www.lorientlejour.com/2026/11/08/elections-municipales">Élections municipales : ce qui change cette année</a>
  <a href="https://twitter.com/lorientlejour/status/1">Suivez-nous sur les réseaux sociaux</a>
  <a href="/abonnement">S'abonner</a>
</body></html>`;

test("homepage links: keeps articles, drops nav, tags, authors, other hosts and duplicates", () => {
  const items = homepageItems(HOMEPAGE, "https://www.lorientlejour.com/");
  assert.deepEqual(items.map((i) => i.link), [
    "https://www.lorientlejour.com/article/1459876/le-parlement-vote-le-budget.html",
    "https://www.lorientlejour.com/article/1459877/beyrouth-la-nuit.html",
    "https://www.lorientlejour.com/2026/11/08/elections-municipales",
  ]);
  assert.equal(items[0].title, "Le Parlement vote le budget 2027 après des semaines de débat");
  assert.equal(items[0].imageUrl, "https://www.lorientlejour.com/img/a.jpg");
});

test("user sources merge after the built-ins, with their hosts and language", () => {
  const user = [{
    id: sourceIdFor("https://www.lorientlejour.com/"),
    name: "L'Orient-Le Jour",
    lang: "fr" as const,
    homepage: "https://www.lorientlejour.com/",
    hosts: ["lorientlejour.com", "www.lorientlejour.com"],
    feeds: [{ name: "À la une", url: "" }],
    kind: "news" as const,
  }];
  const { sites, feeds } = mergeSources(SITES, FEEDS, user);
  assert.equal(sites.length, SITES.length + 1);
  const added = feeds[feeds.length - 1];
  assert.equal(added.source, "L'Orient-Le Jour");
  assert.equal(added.lang, "fr");
  assert.equal(added.fromHomepage, true); // no RSS url: build the list from the homepage
  assert.ok(sites.flatMap((s) => s.hosts).includes("lorientlejour.com"));
  assert.ok(FEEDS.every((f) => f.lang === "fr"));
});

test("video sources saved by older versions are ignored", () => {
  const video = { id: "cat-france24-fr-video", name: "V", lang: "fr" as const, homepage: "https://example.com/", hosts: [], feeds: [{ name: "V", url: "https://example.com/feed" }], kind: "video" as const };
  const { sites, feeds } = mergeSources(SITES, FEEDS, [video]);
  assert.equal(sites.length, SITES.length);
  assert.equal(feeds.length, FEEDS.length);
});

test("source ids are stable per site", () => {
  assert.equal(sourceIdFor("https://www.lorientlejour.com/"), sourceIdFor("https://lorientlejour.com/politique"));
});

test("editions sharing a host resolve by path", () => {
  const mk = (id: string, homepage: string, lang: "fr" | "ar") => ({ id, name: id, homepage, loginUrl: homepage, hosts: ["france24.com", "www.france24.com"], lang });
  const sites = [mk("fr", "https://www.france24.com/fr/", "fr"), mk("ar", "https://www.france24.com/ar/", "ar")];
  assert.equal(siteForUrl("https://www.france24.com/ar/الشرق-الأوسط/20261108-x", sites)?.lang, "ar");
  assert.equal(siteForUrl("https://www.france24.com/fr/france/20261108-y", sites)?.lang, "fr");
});

test("a site's language comes from <html lang>, then its feed, normalised to ISO", () => {
  assert.equal(detectLanguage('<html lang="ar-LB"><head></head>'), "ar");
  assert.equal(detectLanguage("<html><head></head>", "<rss><channel><language>es-ES</language></channel></rss>"), "es");
  assert.equal(detectLanguage('<html lang="de">', "<rss><channel><language>fr</language></channel></rss>"), "de");
  assert.equal(detectLanguage("<html><head></head>"), null);
});
