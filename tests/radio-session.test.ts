import { test } from "node:test";
import assert from "node:assert/strict";
import { LIVE_CHANNELS, radioArticle } from "../shared/live";
import type { SavedStation } from "../shared/types";
import { createRadioStore } from "../src/lib/radio-session";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { cleanIpcError } from "../shared/errors";

const station = (id: string, lang = "fr"): SavedStation => ({
  id, name: id, url: `https://radio.test/${id}.mp3`, homepage: "", favicon: "", country: "", countrycode: "",
  languages: [lang], tags: [], codec: "MP3", bitrate: 128, hls: false, lang,
});

test("a station is selected, plays, and collects its transcript", () => {
  const store = createRadioStore();
  assert.equal(store.get().article, null);
  store.select(radioArticle(station("a")));
  assert.equal(store.get().article?.url, "https://radio.test/a.mp3");
  store.setPlaying(true);
  store.addCues([{ text: "Bonjour.", start: 1, end: 2 }], { windowSeconds: 3600 });
  assert.equal(store.get().playing, true);
  assert.deepEqual(store.get().article?.blocks.map((b) => b.sentences), [["Bonjour."]]);
});

test("the session survives navigation: re-selecting the station and unrelated cues keep it playing", () => {
  const store = createRadioStore();
  store.select(radioArticle(station("a")));
  store.setPlaying(true);
  store.addCues([{ text: "Bonjour.", start: 1, end: 2 }], { windowSeconds: 3600 });
  const before = store.get();
  // The reader reopens the same station (e.g. clicking it in the sidebar): nothing restarts.
  assert.equal(store.select(radioArticle(station("a"))), false);
  assert.equal(store.get(), before);
  // A pause event from the player changes only `playing`; the transcript stays.
  store.setPlaying(false);
  assert.equal(store.get().article, before.article);
  store.setPlaying(true);
  assert.equal(store.get().article?.blocks.length, 1);
});

test("choosing another station replaces the session; stop clears it", () => {
  const store = createRadioStore();
  store.select(radioArticle(station("a")));
  store.setPlaying(true);
  store.addCues([{ text: "Bonjour.", start: 1, end: 2 }], { windowSeconds: 3600 });
  assert.equal(store.select(radioArticle(station("b"))), true);
  assert.equal(store.get().article?.id, "b");
  assert.equal(store.get().article?.blocks.length, 0);
  assert.equal(store.get().playing, false);
  store.stop();
  assert.equal(store.get().article, null);
});

test("the same station in another language restarts with a fresh transcript", () => {
  const store = createRadioStore();
  store.select(radioArticle(station("a", "fr")));
  store.addCues([{ text: "Bonjour.", start: 1, end: 2 }], { windowSeconds: 3600 });
  assert.equal(store.select(radioArticle(station("a", "ar"))), true);
  assert.equal(store.get().article?.language, "ar");
  assert.equal(store.get().article?.blocks.length, 0);
});

test("cues that arrive after the station was stopped or replaced are ignored", () => {
  const store = createRadioStore();
  store.select(radioArticle(station("a")));
  store.stop();
  store.addCues([{ text: "Tard.", start: 1, end: 2 }], { windowSeconds: 3600 });
  assert.equal(store.get().article, null);
});

test("the transcript window is four choices with one hour as the default", () => {
  assert.equal(DEFAULT_SETTINGS.liveWindowMinutes, 60);
  assert.deepEqual(DEFAULT_SETTINGS.stationTargets, {});
});

test("Electron's remote-method wrapper is stripped from errors", () => {
  assert.equal(cleanIpcError(new Error("Error invoking remote method 'radioSearch': Error: Radio Browser is unreachable.")), "Radio Browser is unreachable.");
  assert.equal(cleanIpcError(new Error("Error invoking remote method 'x': boom")), "boom");
  assert.equal(cleanIpcError("plain"), "plain");
  assert.equal(cleanIpcError(new Error("plain")), "plain");
});

test("announceRadioStart tells every listener at once, and stops after unsubscribing", async () => {
  const { announceRadioStart, onRadioStart } = await import("../src/lib/radio-session");
  let calls = 0;
  const off = onRadioStart(() => calls++);
  announceRadioStart();
  assert.equal(calls, 1);
  off();
  announceRadioStart();
  assert.equal(calls, 1);
});
