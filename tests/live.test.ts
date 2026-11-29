import { test } from "node:test";
import assert from "node:assert/strict";
import { LIVE_CHANNELS, asrLocaleFor, ffmpegStreamAllowed, shouldFallBackToFfmpeg, radioArticle } from "../shared/live";
import type { SavedStation } from "../shared/types";

test("every live channel is a radio stream with a language and an address", () => {
  assert.ok(LIVE_CHANNELS.length >= 3);
  for (const ch of LIVE_CHANNELS) {
    assert.ok(["fr", "ar", "en"].includes(ch.lang), ch.name);
    assert.equal(ch.kind, "radio");
    assert.match(ch.url, /^https:/);
  }
  assert.ok(LIVE_CHANNELS.some((c) => c.kind === "radio" && c.lang === "fr"));
  assert.ok(LIVE_CHANNELS.some((c) => c.kind === "radio" && c.lang === "ar"));
});

const station = (languages: string[], lang: string): SavedStation => ({
  id: "s1", name: "Test FM", url: "http://example.com/stream", homepage: "", favicon: "", country: "", countrycode: "",
  languages, tags: [], codec: "MP3", bitrate: 0, hls: false, lang,
});

test("a saved station opens as a live radio article in its drawer language", () => {
  const s = station(["ar", "fr"], "ar");
  const a = radioArticle(s);
  assert.equal(a.kind, "radio");
  assert.equal(a.live, true);
  assert.equal(a.language, "ar");
  assert.equal(a.url, s.url);
  assert.equal(a.title, s.name);
  assert.deepEqual(a.blocks, []);
  assert.deepEqual(a.cues, []);
});

test("recognition uses the station's chosen language, never auto just because several are tagged", () => {
  assert.equal(asrLocaleFor(station(["ar", "fr"], "ar")), "ar-AE");
  assert.equal(asrLocaleFor(station(["fr", "ar"], "fr")), "fr-FR");
  assert.equal(asrLocaleFor(station([], "ar")), "ar-AE");
  assert.equal(asrLocaleFor(station(["sw"], "sw")), "auto"); // no recogniser locale for it
});

test("ffmpeg is only given http(s) addresses of saved stations", () => {
  const known = (url: string) => (url === "http://example.com/stream" ? station(["fr"], "fr") : undefined);
  assert.equal(ffmpegStreamAllowed("http://example.com/stream", known), true);
  assert.equal(ffmpegStreamAllowed("http://example.com/other", known), false);
  for (const bad of ["file:///etc/hosts", "/etc/hosts", "concat:a|b", "tcp://example.com:1", "-i", ""]) {
    assert.equal(ffmpegStreamAllowed(bad, () => station(["fr"], "fr")), false, bad);
  }
});

test("silent capture only counts while playback actually advances", () => {
  const tick = (currentTime: number, maxLevel = 0) => ({ currentTime, maxLevel });
  // Buffering: the clock never moves, so no amount of waiting is playback.
  assert.equal(shouldFallBackToFfmpeg(Array.from({ length: 30 }, () => tick(0))), false);
  // Eight seconds of progress with a silent tap: fall back.
  assert.equal(shouldFallBackToFfmpeg(Array.from({ length: 9 }, (_, i) => tick(i))), true);
  // Not yet eight seconds of progress.
  assert.equal(shouldFallBackToFfmpeg(Array.from({ length: 7 }, (_, i) => tick(i))), false);
  // Stalls then plays: only progress counts.
  assert.equal(shouldFallBackToFfmpeg([tick(0), tick(0), tick(0), tick(1), tick(2), tick(3), tick(4), tick(5), tick(6)]), false);
  // The tap heard something at any point: never fall back.
  assert.equal(shouldFallBackToFfmpeg(Array.from({ length: 12 }, (_, i) => tick(i, i === 3 ? 0.05 : 0))), false);
});

import { isHttpUrl, pendingMark, liveEventIsCurrent } from "../shared/live";

test("only http(s) addresses count as web addresses", () => {
  assert.equal(isHttpUrl("https://a.org/x"), true);
  assert.equal(isHttpUrl("http://a.org"), true);
  for (const u of ["file:///etc/hosts", "javascript:alert(1)", "ftp://a.org", "nope", ""]) assert.equal(isHttpUrl(u), false, u);
});

test("no pending placeholder when no translation is coming, for live and articles alike", () => {
  assert.equal(pendingMark(false, false), "none");
  assert.equal(pendingMark(true, false), "none");
  assert.equal(pendingMark(true, undefined), "dots");
  assert.equal(pendingMark(true, true), "dots");
  assert.equal(pendingMark(false, undefined), "shimmer");
  assert.equal(pendingMark(false, true), "shimmer");
});

test("live events from another session are ignored", () => {
  assert.equal(liveEventIsCurrent({ type: "final", sid: 2 }, 2), true);
  assert.equal(liveEventIsCurrent({ type: "final", sid: 1 }, 2), false);
  assert.equal(liveEventIsCurrent({ type: "partial" }, 2), false);
});
