import { test } from "node:test";
import assert from "node:assert/strict";
import { officialStreams, searchChannels, iso1, indexIsFresh, type IptvChannel, type IptvFeed, type IptvStream } from "../electron/tv";
import { BUILTIN_CHANNELS, mergeBuiltinChannels, removeChannel, saveChannel, isValidChannel, sanitizeChannels } from "../electron/channels";
import { nowPlaying, type NowPlayingReader } from "../shared/floating";
import { tvArticle, ffmpegStreamAllowed } from "../shared/live";
import { subtitleView, SUBTITLE_HOLD_MIN, SUBTITLE_WAIT_MAX } from "../shared/tv";
import { languagesWithContent } from "../shared/language-switch";
import type { Article, Channel } from "../shared/types";

// Entries cut from the real iptv-org index (2026-11-08).
const CHANNELS: IptvChannel[] = [
  { id: "France24.fr", name: "France 24", alt_names: [], country: "FR", categories: ["news"], is_nsfw: false, closed: null, website: "https://www.france24.com/" },
  { id: "Alarabiya.ae", name: "Alarabiya", alt_names: ["العربية"], country: "AE", categories: ["news"], is_nsfw: false, closed: null, website: "https://www.alarabiya.net/" },
  { id: "EuronewsFrench.fr", name: "Euronews French", alt_names: ["Euronews Français"], country: "FR", categories: ["news"], is_nsfw: false, closed: null, website: "https://fr.euronews.com/" },
  { id: "AlJazeera.qa", name: "Al Jazeera", alt_names: [], country: "QA", categories: ["news"], is_nsfw: false, closed: null, website: "https://www.aljazeera.net/" },
  { id: "ChacoTV.ar", name: "Chaco TV", alt_names: [], country: "AR", categories: ["general"], is_nsfw: false, closed: null, website: "https://chaco.gov.ar/" },
  { id: "Old.fr", name: "Old News", alt_names: [], country: "FR", categories: ["news"], is_nsfw: false, closed: "2020-01-01", website: "https://www.old.fr/" },
  { id: "Culture.fr", name: "Culture TV", alt_names: [], country: "FR", categories: ["culture"], is_nsfw: false, closed: null, website: "https://www.culture.fr/" },
];
const FEEDS: IptvFeed[] = [
  { channel: "France24.fr", id: "French", is_main: true, languages: ["fra"] },
  { channel: "France24.fr", id: "Arabic", is_main: false, languages: ["ara"] },
  { channel: "France24.fr", id: "English", is_main: false, languages: ["eng"] },
  { channel: "Alarabiya.ae", id: "SD", is_main: true, languages: ["ara"] },
  { channel: "EuronewsFrench.fr", id: "SD", is_main: true, languages: ["fra"] },
  { channel: "AlJazeera.qa", id: "Arabic", is_main: true, languages: ["ara"] },
  { channel: "ChacoTV.ar", id: "SD", is_main: true, languages: ["spa"] },
  { channel: "Old.fr", id: "SD", is_main: true, languages: ["fra"] },
  { channel: "Culture.fr", id: "SD", is_main: true, languages: ["fra"] },
];
const s = (channel: string | null, feed: string | null, url: string, extra: Partial<IptvStream> = {}): IptvStream => ({ channel, feed, title: channel ?? "x", url, quality: "720p", user_agent: null, referrer: null, ...extra });
const STREAMS: IptvStream[] = [
  s("France24.fr", "French", "https://live.france24.com/hls/live/2037179/F24_FR_HI_HLS/master_5000.m3u8"),
  s("France24.fr", "French", "https://freem3u.xyz/api/live/play.m3u8?vid=10007"),
  s("France24.fr", "English", "https://freem3u.xyz/api/live/play.m3u8?vid=96"),
  s("France24.fr", "Arabic", "https://live.france24.com/hls/live/2037222/F24_AR_HI_HLS/master_5000.m3u8"),
  s("Alarabiya.ae", "SD", "http://185.9.2.18/chid_146/index.m3u8"),
  s("Alarabiya.ae", "SD", "https://live.alarabiya.net/alarabiapublish/alarabiya.smil/playlist.m3u8"),
  s("EuronewsFrench.fr", "SD", "https://2f6c5bf4.wurl.com/master/f36d25e7e52f1ba8d7e56eb859c636563214f541/UmxheHhUVi1ldV9FdXJvbmV3c0ZyYW5jYWlzX0hMUw/playlist.m3u8"),
  s("EuronewsFrench.fr", "SD", "https://cdn-euronews.akamaized.net/live/eds/euronews-fr/25026/index.m3u8"),
  s("AlJazeera.qa", "Arabic", "https://op-group1-swiftservehd-1.dens.tv/s/s16/index.m3u8", { user_agent: "Mozilla/5.0", referrer: "https://www.dens.tv/" }),
  s("AlJazeera.qa", "Arabic", "https://www.aljazeera.net/live/needs-referrer.m3u8", { referrer: "https://www.aljazeera.net/" }),
  s("ChacoTV.ar", "SD", "rtmp://wowzasrv.chaco.gov.ar/Streamtv/chacotv"),
  s(null, null, "https://wowzasrv.chaco.gov.ar/Streamtv/chacotv/playlist.m3u8"),
  s("Old.fr", "SD", "https://live.old.fr/index.m3u8"),
  s("Culture.fr", "SD", "https://live.culture.fr/index.m3u8"),
  s("Culture.fr", "SD", "http://[2001:db8::1]/index.m3u8"),
];

test("officialStreams drops bare-IP, user-agent/referrer and non-http(s) entries and keeps same-domain streams", () => {
  const out = officialStreams(STREAMS, CHANNELS, FEEDS);
  const urls = out.map((c) => c.url);
  assert.ok(urls.includes("https://live.france24.com/hls/live/2037179/F24_FR_HI_HLS/master_5000.m3u8"));
  assert.ok(urls.includes("https://live.france24.com/hls/live/2037222/F24_AR_HI_HLS/master_5000.m3u8"));
  assert.ok(urls.includes("https://live.alarabiya.net/alarabiapublish/alarabiya.smil/playlist.m3u8"));
  assert.ok(!urls.some((u) => u.includes("185.9.2.18")), "bare IPv4 host");
  assert.ok(!urls.some((u) => u.includes("2001:db8")), "bare IPv6 host");
  assert.ok(!urls.some((u) => u.includes("dens.tv")), "needs a user agent");
  assert.ok(!urls.some((u) => u.includes("needs-referrer")), "needs a referrer");
  assert.ok(!urls.some((u) => u.startsWith("rtmp:")), "not http(s)");
  assert.ok(!urls.some((u) => u.includes("freem3u")), "third-party re-broadcast");
  assert.ok(!urls.some((u) => u.includes("wurl.com")), "third-party re-broadcast");
  assert.ok(!urls.some((u) => u.includes("old.fr")), "closed channel");
  assert.ok(!urls.some((u) => u.includes("chaco")), "no channel to check it against");
});

test("officialStreams keeps one stream per channel feed, the broadcaster's own CDN name when no same-domain stream exists", () => {
  const out = officialStreams(STREAMS, CHANNELS, FEEDS);
  const euronews = out.filter((c) => c.id.startsWith("EuronewsFrench.fr"));
  assert.deepEqual(euronews.map((c) => c.url), ["https://cdn-euronews.akamaized.net/live/eds/euronews-fr/25026/index.m3u8"]);
  assert.equal(out.filter((c) => c.id === "France24.fr@French").length, 1);
});

test("officialStreams fills a channel's fields: languages as ISO 639-1 from its feed, country, website", () => {
  const out = officialStreams(STREAMS, CHANNELS, FEEDS);
  const f24ar = out.find((c) => c.id === "France24.fr@Arabic")!;
  assert.deepEqual(f24ar.languages, ["ar"]);
  assert.equal(f24ar.country, "FR");
  assert.equal(f24ar.website, "https://www.france24.com/");
  assert.equal(f24ar.name, "France 24 (Arabic)");
  assert.equal(out.find((c) => c.id === "France24.fr@French")!.name, "France 24");
  assert.deepEqual(out.find((c) => c.id === "Alarabiya.ae@SD")!.languages, ["ar"]);
});

test("iso1 maps the index's ISO 639-3 codes to Readr's codes", () => {
  assert.equal(iso1("fra"), "fr");
  assert.equal(iso1("ara"), "ar");
  assert.equal(iso1("eng"), "en");
  assert.equal(iso1("zho"), "zh");
  assert.equal(iso1("xxx"), null);
});

test("searchChannels filters by language, country and name, news first", () => {
  const all = officialStreams(STREAMS, CHANNELS, FEEDS);
  const fr = searchChannels(all, { language: "fr" });
  assert.deepEqual(fr.map((c) => c.id), ["EuronewsFrench.fr@SD", "France24.fr@French", "Culture.fr@SD"]);
  assert.deepEqual(searchChannels(all, { language: "ar", country: "AE" }).map((c) => c.id), ["Alarabiya.ae@SD"]);
  assert.deepEqual(searchChannels(all, { name: "العربية" }).map((c) => c.id), ["Alarabiya.ae@SD"]);
  assert.deepEqual(searchChannels(all, { name: "france 24", language: "ar" }).map((c) => c.id), ["France24.fr@Arabic"]);
});

test("the index is refreshed at most daily", () => {
  const now = Date.parse("2026-11-08T12:00:00Z");
  assert.equal(indexIsFresh(now - 3600_000, now), true);
  assert.equal(indexIsFresh(now - 25 * 3600_000, now), false);
  assert.equal(indexIsFresh(null, now), false);
});

const channel = (id: string, lang = "fr"): Channel => ({ id, name: id, url: `https://tv.test/${id}.m3u8`, website: "", country: "FR", languages: [lang], categories: ["news"] });

test("the built-in channels are the official ones from the brief", () => {
  const byId = Object.fromEntries(BUILTIN_CHANNELS.map((c) => [c.name, [c.lang, c.url]]));
  assert.deepEqual(byId["France 24"], ["fr", "https://live.france24.com/hls/live/2037179/F24_FR_HI_HLS/master_5000.m3u8"]);
  assert.deepEqual(byId["Asharq News"], ["ar", "https://live-news.asharq.com/asharq.m3u8"]);
  assert.deepEqual(byId["Al Jazeera"], ["ar", "https://live-hls-web-aja-gcp.thehlive.com/AJA/index.m3u8"]);
  assert.deepEqual(byId["France 24 Arabic"], ["ar", "https://live.france24.com/hls/live/2037222/F24_AR_HI_HLS/master_5000.m3u8"]);
  assert.equal(new Set(BUILTIN_CHANNELS.map((c) => c.id)).size, BUILTIN_CHANNELS.length);
  assert.ok(BUILTIN_CHANNELS.every((c) => c.id.startsWith("builtin-tv-") && c.url.startsWith("https://")));
});

test("the built-in merge happens once, and a removed channel stays removed", () => {
  const first = mergeBuiltinChannels(null, []);
  assert.equal(first.channels.length, BUILTIN_CHANNELS.length);
  assert.deepEqual(first.offered, BUILTIN_CHANNELS.map((c) => c.id));
  const again = mergeBuiltinChannels(first.channels, first.offered);
  assert.equal(again.channels.length, BUILTIN_CHANNELS.length);
  const removed = removeChannel(first.channels, BUILTIN_CHANNELS[0].id);
  assert.equal(mergeBuiltinChannels(removed, first.offered).channels.length, BUILTIN_CHANNELS.length - 1);
  // A user's own list gains the built-ins once, after their channels.
  const mine = saveChannel([], channel("mine"), "fr");
  const merged = mergeBuiltinChannels(mine, []);
  assert.equal(merged.channels[0].id, "mine");
  assert.equal(merged.channels.length, BUILTIN_CHANNELS.length + 1);
});

test("saving a channel files it under a language without duplicating it", () => {
  const once = saveChannel([], channel("a"), "fr");
  const moved = saveChannel(once, channel("a"), "ar");
  assert.equal(moved.length, 1);
  assert.equal(moved[0].lang, "ar");
});

test("channels from the renderer must have an http(s) url, a name and string languages; bad files are ignored", () => {
  assert.equal(isValidChannel(channel("a")), true);
  assert.equal(isValidChannel({ ...channel("a"), url: "file:///etc/hosts" }), false);
  assert.equal(isValidChannel({ ...channel("a"), languages: "fr" }), false);
  assert.equal(isValidChannel(null), false);
  assert.equal(sanitizeChannels("x"), null);
  assert.deepEqual(sanitizeChannels([{ ...channel("a"), lang: "fr" }, { url: 1 }]), [{ ...channel("a"), lang: "fr" }]);
});

test("a TV channel opens as a live article of kind tv; ffmpeg may open it once it is known", () => {
  const a = tvArticle({ ...channel("f24"), lang: "fr" });
  assert.equal(a.kind, "tv");
  assert.equal(a.live, true);
  assert.equal(a.language, "fr");
  assert.equal(a.source, "Live TV");
  assert.equal(ffmpegStreamAllowed(a.url, (u) => (u === a.url ? { url: u, lang: "fr" } : undefined)), true);
});

const idle: NowPlayingReader = { active: false, article: null, playing: false, index: 0, keys: [], sentences: [] };
const live = (kind: "radio" | "tv") => ({ title: kind, source: kind, language: "fr", url: `http://${kind}`, kind, blocks: [{ type: "p", sentences: ["Un.", "Deux."] }] }) as unknown as Article;

test("nowPlaying across radio, tv and article", () => {
  assert.equal(nowPlaying({ article: live("radio"), playing: true, failed: false }, idle)!.kind, "radio");
  const tv = nowPlaying({ article: live("tv"), playing: true, failed: false }, idle)!;
  assert.equal(tv.kind, "tv");
  assert.deepEqual(tv.sentences.map((x) => x.text), ["Un.", "Deux."]);
  const reading: NowPlayingReader = { active: true, article: { title: "A", source: "Le Monde", language: "fr", url: "http://a" }, playing: true, index: 0, keys: ["0:0"], sentences: ["A."] };
  assert.equal(nowPlaying({ article: live("tv"), playing: false, failed: false }, reading)!.kind, "article");
});

test("subtitles: the newest final holds for a moment, then the words being heard show faded", () => {
  const last = { text: "Le président est arrivé à Paris.", at: 1000 };
  // Just final: solid, with its translation.
  assert.deepEqual(subtitleView("et puis", last, 1000 + 500), { text: last.text, final: true });
  // After the hold, the words being heard replace it, faded.
  assert.deepEqual(subtitleView("et puis", last, 1000 + 60_000), { text: "et puis", final: false });
  // Nothing being heard: the final stays.
  assert.deepEqual(subtitleView("", last, 1000 + 60_000), { text: last.text, final: true });
  // Nothing yet at all.
  assert.deepEqual(subtitleView("", null, 0), { text: "", final: false });
  assert.deepEqual(subtitleView("bonjour", null, 0), { text: "bonjour", final: false });
  assert.ok(SUBTITLE_HOLD_MIN >= 2000);
});

test("subtitles: a final whose translation is on its way stays until it arrives (within a limit)", () => {
  const last = { text: "Bonjour.", at: 1000, waiting: true };
  assert.equal(subtitleView("et puis", last, 1000 + 9000).final, true);
  assert.equal(subtitleView("et puis", last, 1000 + SUBTITLE_WAIT_MAX + 1).final, false);
});

test("languagesWithContent counts saved channels", () => {
  assert.deepEqual(languagesWithContent([], [], [], [], [{ lang: "ar" }]), ["ar"]);
  assert.deepEqual(languagesWithContent([], [], [{ language: "de", kind: "tv" }], [], []), []);
});

// ---------- fix round 1 ----------
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTvIndex, isPublicStreamUrl, TV_RETRY_AFTER } from "../electron/tv";
import { dataSavingSrc } from "../shared/tv";

test("data saving: hidden plays the variant; once ffmpeg takes over no new switch to audio only, but visible always restores the full stream", () => {
  const url = "https://live-news.asharq.com/asharq.m3u8";
  const audio = "https://live-news.asharq.com/asharq_audio_1.m3u8";
  // Hidden → audio only.
  assert.equal(dataSavingSrc(url, { visible: false, ffmpeg: false, variant: audio }), audio);
  // ffmpeg takes over while audio only: still hidden, it doesn't switch again to audio only…
  assert.equal(dataSavingSrc(url, { visible: false, ffmpeg: true, variant: audio }), url);
  // …and visible restores the full stream.
  assert.equal(dataSavingSrc(url, { visible: true, ffmpeg: true, variant: audio }), url);
  assert.equal(dataSavingSrc(url, { visible: true, ffmpeg: false, variant: audio }), url);
  // No variant: the full stream.
  assert.equal(dataSavingSrc(url, { visible: false, ffmpeg: false, variant: null }), url);
});

test("channel fetches refuse bare IPs, loopback and private-LAN hosts", () => {
  assert.equal(isPublicStreamUrl("https://live.france24.com/hls/x.m3u8"), true);
  for (const bad of [
    "http://127.0.0.1/x.m3u8", "http://10.0.0.5/x.m3u8", "http://192.168.1.2:8080/x", "http://[::1]/x", "http://localhost:8765/health",
    "http://router.local/x", "http://foo.localhost/x", "http://nas.lan/x", "http://box.home.arpa/x", "http://svc.internal/x", "file:///etc/hosts", "ftp://x.com/a",
  ]) assert.equal(isPublicStreamUrl(bad), false, bad);
});

test("officialStreams matches the broadcaster's name as a whole host label or label prefix, never any substring", () => {
  const ch: IptvChannel = { id: "EuronewsFrench.fr", name: "Euronews French", alt_names: [], country: "FR", categories: ["news"], is_nsfw: false, closed: null, website: "https://fr.euronews.com/" };
  const feed: IptvFeed = { channel: ch.id, id: "SD", is_main: true, languages: ["fra"] };
  const pick = (url: string) => officialStreams([s(ch.id, "SD", url)], [ch], [feed]).map((c) => c.url);
  assert.deepEqual(pick("https://cdn-euronews.akamaized.net/live/index.m3u8").length, 1);
  assert.deepEqual(pick("https://euronewsfr.cdn.example.net/live/index.m3u8").length, 1);
  assert.deepEqual(pick("https://noteuronews.example.net/live/index.m3u8"), []);
  assert.deepEqual(pick("https://my-mirror-of-xeuronews.example.net/live/index.m3u8"), []);
  // A website on a shared host (a private suffix) doesn't make every stream on that host official.
  const gh: IptvChannel = { ...ch, id: "Gh.fr", website: "https://somechannel.github.io/" };
  assert.deepEqual(officialStreams([s("Gh.fr", "SD", "https://otherchannel.github.io/live.m3u8")], [gh], [{ ...feed, channel: "Gh.fr" }]), []);
});

test("a failed refresh serves the stale list at once and waits an hour before trying again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "readr-tv-"));
  let now = Date.parse("2026-11-08T12:00:00Z");
  let calls = 0;
  let fail = false;
  const data: Record<string, unknown> = { streams: STREAMS, channels: CHANNELS, feeds: FEEDS };
  const index = createTvIndex({
    dir,
    now: () => now,
    fetchJson: async (url) => {
      calls++;
      if (fail) throw new Error("offline");
      return data[url.split("/").pop()!.replace(".json", "")];
    },
  });
  const first = await index();
  assert.ok(first.length > 0);
  const fetchedOnce = calls;
  now += 25 * 3600_000; // stale
  fail = true;
  assert.deepEqual(await index(), first); // stale list served
  const afterFail = calls;
  now += 10 * 60_000; // ten minutes later: no new attempt
  assert.deepEqual(await index(), first);
  assert.equal(calls, afterFail);
  now += TV_RETRY_AFTER; // an hour on: tries again
  await index();
  assert.ok(calls > afterFail);
  assert.ok(fetchedOnce >= 1);
});
