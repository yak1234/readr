import { test } from "node:test";
import assert from "node:assert/strict";
import { SEED_STATIONS, removeStation, saveStation, withSeed } from "../electron/stations";
import { LIVE_CHANNELS } from "../shared/live";
import type { Station } from "../shared/types";

const station = (id: string): Station => ({
  id, name: id, url: `https://example.com/${id}`, homepage: "", favicon: "", country: "", countrycode: "",
  languages: [], tags: [], codec: "MP3", bitrate: 128, hls: false,
});

test("first run seeds the four radio stations from the live channels", () => {
  const list = withSeed(null);
  assert.equal(list.length, 4);
  const radio = LIVE_CHANNELS.filter((c) => c.kind === "radio");
  for (const c of radio) assert.ok(list.some((s) => s.url === c.url && s.lang === c.lang));
  assert.equal(new Set(list.map((s) => s.id)).size, 4);
  assert.ok(SEED_STATIONS.every((s) => s.id.startsWith("seed-")));
});

test("an empty saved list stays empty", () => {
  assert.deepEqual(withSeed([]), []);
});

test("saving an existing id with a new language moves it without duplicating", () => {
  const once = saveStation([], station("a"), "fr");
  const moved = saveStation(once, station("a"), "ar");
  assert.equal(moved.length, 1);
  assert.equal(moved[0].lang, "ar");
});

test("removing a station drops only that id", () => {
  const list = saveStation(saveStation([], station("a"), "fr"), station("b"), "fr");
  assert.deepEqual(removeStation(list, "a").map((s) => s.id), ["b"]);
});

import { isValidStation, sanitizeStations } from "../electron/stations";

test("stations from the renderer must have an http(s) url, a name and string languages", () => {
  assert.equal(isValidStation(station("a")), true);
  assert.equal(isValidStation({ ...station("a"), url: "file:///etc/hosts" }), false);
  assert.equal(isValidStation({ ...station("a"), name: 3 }), false);
  assert.equal(isValidStation({ ...station("a"), languages: "fr" }), false);
  assert.equal(isValidStation({ ...station("a"), languages: [1] }), false);
  assert.equal(isValidStation(null), false);
  assert.equal(isValidStation("x"), false);
});

test("a stations file that is not a list is treated like no file; bad entries are dropped", () => {
  assert.equal(sanitizeStations({ stations: [] }), null);
  assert.equal(sanitizeStations("x"), null);
  assert.equal(sanitizeStations(null), null);
  assert.deepEqual(sanitizeStations([station("a"), { url: 3 }, null]), [station("a")]);
  assert.deepEqual(sanitizeStations([]), []);
});

import { BUILTIN_STATIONS, mergeBuiltins } from "../electron/stations";
import { audioOnlyVariant } from "../shared/hls";

test("BFM Business is the only built-in station", () => {
  assert.deepEqual(BUILTIN_STATIONS.map((s) => [s.url, s.lang, s.countrycode]), [["https://audio.bfmtv.com/bfmbusiness_128.mp3", "fr", "FR"]]);
});

test("an existing list gains BFM once", () => {
  const saved = saveStation([], station("a"), "fr");
  const first = mergeBuiltins(saved, []);
  assert.deepEqual(first.stations.map((s) => s.id), ["a", BUILTIN_STATIONS[0].id]);
  assert.deepEqual(first.offered, [BUILTIN_STATIONS[0].id]);
  const second = mergeBuiltins(first.stations, first.offered);
  assert.equal(second.stations.length, 2);
});

test("after the user removes BFM the merge does not re-add it", () => {
  const first = mergeBuiltins([], []);
  const removed = removeStation(first.stations, BUILTIN_STATIONS[0].id);
  assert.deepEqual(mergeBuiltins(removed, first.offered).stations, []);
});

test("a fresh install gets the seeds plus BFM", () => {
  const r = mergeBuiltins(null, []);
  assert.equal(r.stations.length, SEED_STATIONS.length + 1);
  assert.ok(r.stations.some((s) => s.id === BUILTIN_STATIONS[0].id));
});

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,CODECS="avc1.4d401f,mp4a.40.2",RESOLUTION=640x360
video/360.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=180000,CODECS="mp4a.40.2"
audio/aac.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.640028,mp4a.40.2"
video/720.m3u8
`;

test("audioOnlyVariant returns the absolute mp4a-only variant url", () => {
  assert.equal(audioOnlyVariant(MASTER, "https://cdn.example.com/live/master.m3u8"), "https://cdn.example.com/live/audio/aac.m3u8");
});

test("audioOnlyVariant is null without an audio-only variant", () => {
  const noAudio = MASTER.replace(/#EXT-X-STREAM-INF:BANDWIDTH=180000.*\naudio\/aac.m3u8\n/, "");
  assert.equal(audioOnlyVariant(noAudio, "https://cdn.example.com/live/master.m3u8"), null);
});
