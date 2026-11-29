import { test } from "node:test";
import assert from "node:assert/strict";
import { FEED_TIMEOUT_MS, fetchFeed, parseFeed } from "../electron/feeds";

test("parses RSS 2.0 with media:content images", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Le Monde.fr</title>
    <item>
      <title><![CDATA[En Algérie, la mémoire de l'indépendance]]></title>
      <link>https://www.lemonde.fr/afrique/article/2026/11/06/exemple_123.html</link>
      <description><![CDATA[<p>Un <b>récit</b> &nbsp;détaillé.</p>]]></description>
      <pubDate>Fri, 06 Nov 2026 10:00:00 +0100</pubDate>
      <media:content url="https://img.lemde.fr/x.jpg" width="644" height="322"/>
    </item>
  </channel></rss>`;
  const [item] = parseFeed(xml);
  assert.equal(item.title, "En Algérie, la mémoire de l'indépendance");
  assert.equal(item.link, "https://www.lemonde.fr/afrique/article/2026/11/06/exemple_123.html");
  assert.equal(item.description, "Un récit détaillé.");
  assert.equal(item.imageUrl, "https://img.lemde.fr/x.jpg");
});

test("an enclosure is an image only when it is one; a media:content video is passed over", () => {
  const xml = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
    <item><title>Un podcast</title><link>https://example.test/p</link><enclosure url="https://example.test/p.mp3" type="audio/mpeg" length="1"/></item>
    <item><title>Une photo</title><link>https://example.test/i</link><enclosure url="https://example.test/i.jpg" type="image/jpeg" length="1"/></item>
    <item><title>Une vidéo</title><link>https://example.test/v</link>
      <media:content url="https://example.test/v.mp4" medium="video"/><media:content url="https://example.test/v.jpg" medium="image"/></item>
    <item><title>Un groupe</title><link>https://example.test/g</link>
      <media:group><media:content url="https://example.test/g.jpg" type="image/jpeg"/></media:group></item>
    <item><title>Une vignette groupée</title><link>https://example.test/t</link>
      <media:group><media:content url="https://example.test/t.mp4" medium="video"/><media:thumbnail url="https://example.test/t.jpg"/></media:group></item>
  </channel></rss>`;
  assert.deepEqual(parseFeed(xml).map((i) => i.imageUrl), ["", "https://example.test/i.jpg", "https://example.test/v.jpg", "https://example.test/g.jpg", "https://example.test/t.jpg"]);
});

test("Atom entries keep their media:content or image enclosure", () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
    <entry><title>Un</title><link href="https://example.test/1"/><media:content url="https://example.test/1.jpg" medium="image"/></entry>
    <entry><title>Deux</title><link rel="alternate" href="https://example.test/2"/><link rel="enclosure" type="image/png" href="https://example.test/2.png"/></entry>
  </feed>`;
  assert.deepEqual(parseFeed(xml).map((i) => i.imageUrl), ["https://example.test/1.jpg", "https://example.test/2.png"]);
});

test("parses Atom entries", () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry><title>Vu de l'étranger</title><link rel="alternate" href="https://www.courrierinternational.com/article/x"/>
    <updated>2026-11-06T09:00:00Z</updated><summary>Résumé</summary></entry>
  </feed>`;
  const items = parseFeed(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].link, "https://www.courrierinternational.com/article/x");
});

test("decodes HTML entities in titles and descriptions", () => {
  const xml = `<rss><channel><item><title>L&#039;économie &amp; la &quot;crise&quot;</title><link>https://x.fr/a</link>
    <description>&lt;p&gt;Mesures&amp;nbsp;: &quot;quot&quot; &#x27;ok&#x27; &eacute;t&eacute;&lt;/p&gt;</description></item></channel></rss>`;
  const [item] = parseFeed(xml);
  assert.equal(item.title, `L'économie & la "crise"`);
  assert.equal(item.description, `Mesures : "quot" 'ok' été`);
});

test("fetchFeed refuses a feed address that is not http(s)", async () => {
  const { fetchFeed } = await import("../electron/feeds");
  let called = false;
  const session = { fetch: async () => { called = true; return { ok: true, text: async () => "" }; } } as any;
  await assert.rejects(fetchFeed({ id: "x", source: "x", name: "x", homepage: "https://a.org/", url: "file:///etc/hosts" } as any, session), /http/i);
  assert.equal(called, false);
});

// A feed that never answers must not hold one of the shared queue's slots for ever.
type Init = { signal?: AbortSignal };
const sessionWith = (fetch: (url: string, init: Init) => Promise<unknown>) => ({ fetch }) as unknown as import("electron").Session;
/** A request that only ends when it is told to stop, rejecting with `reason(signal)`. */
const hangs = (reason: (signal: AbortSignal) => unknown) => (_url: string, init: Init) =>
  new Promise<never>((_, reject) => init.signal!.addEventListener("abort", () => reject(reason(init.signal!))));
const feed = { id: "f", name: "À la une", source: "Le Monde", lang: "fr", url: "https://example.test/rss.xml", homepage: "https://example.test/" } as import("../shared/types").Feed;

test("a feed that never answers fails with a plain message once its time is up", async () => {
  const seen: Init[] = [];
  const session = sessionWith((url, init) => (seen.push(init), hangs((s) => s.reason)(url, init)));
  const started = Date.now();
  await assert.rejects(fetchFeed(feed, session, undefined, 50), /took too long/i);
  assert.ok(Date.now() - started < 2000);
  assert.ok(seen[0].signal, "the request carries an abort signal");
});

test("a timeout is recognised by the signal, whatever the request rejects with", async () => {
  for (const reason of [() => new DOMException("aborted", "AbortError"), () => new DOMException("timed out", "TimeoutError"), () => new Error("socket hang up")]) {
    await assert.rejects(fetchFeed(feed, sessionWith(hangs(reason)), undefined, 30), /took too long/i);
  }
});

test("an error before the time is up passes through", async () => {
  await assert.rejects(fetchFeed(feed, sessionWith(() => Promise.reject(new Error("boom"))), undefined, 5000), /boom/);
});

test("one deadline covers the moved-address fallback too", async () => {
  let calls = 0;
  const session = sessionWith((url, init) => (++calls === 1 ? Promise.resolve({ ok: false, status: 404 }) : hangs((s) => s.reason)(url, init)));
  await assert.rejects(fetchFeed(feed, session, undefined, 50), /took too long/i);
  assert.equal(calls, 2);
});

test("a homepage load that never ends fails with the plain message, and is told to stop", async () => {
  let told: AbortSignal | undefined;
  const loadPage = (_url: string, signal: AbortSignal) => ((told = signal), new Promise<string>(() => undefined)); // ignores the signal
  const started = Date.now();
  await assert.rejects(fetchFeed({ ...feed, url: "", fromHomepage: true }, sessionWith(() => Promise.reject(new Error("unused"))), loadPage, 50), /took too long/i);
  assert.ok(Date.now() - started < 2000);
  assert.equal(told?.aborted, true);
});

test("the feed timeout is fifteen seconds", () => {
  assert.equal(FEED_TIMEOUT_MS, 15_000);
});
