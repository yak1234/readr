import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../electron/db/index";
import { LiveClips, PcmRing } from "../electron/clips";
import { listSessions, sessionSentences } from "../electron/live-history";
import { LiveRecording, liveSessionStart } from "../electron/live-recording";

const open = () => openDb(join(mkdtempSync(join(tmpdir(), "readr-live-recording-")), "readr.db"));
const cues = [{ text: "Bonjour.", start: 1, end: 2 }];
const start = { kind: "radio" as const, stationId: "bfm", stationName: "BFM Business", lang: "fr" };

test("captions never wait on the database: while it isn't ready, finals go out without ids at once", async () => {
  const clips = new LiveClips(new PcmRing(16000));
  const rec = new LiveRecording(() => null, start, clips);
  assert.deepEqual(await rec.save(cues, { startSample: 0, endSample: 100 }), cues);
  await rec.end();
});

test("a recording saves its sentences under one session, remembers their audio, and ends it", async () => {
  const db = await open();
  try {
    const clips = new LiveClips(new PcmRing(16000));
    clips.push(new Int16Array(8000));
    const rec = new LiveRecording(() => db, start, clips);
    const [a] = await rec.save(cues, { startSample: 0, endSample: 4000 });
    const [b] = await rec.save([{ text: "Encore.", start: 3, end: 4 }], null);
    assert.ok(a.id && b.id);
    assert.ok(clips.pcm(a.id!));
    assert.equal(clips.pcm(b.id!), null);
    await rec.end();
    const sessions = await listSessions(db, ["bfm"]);
    assert.equal(sessions.length, 1);
    assert.ok(sessions[0].endedAt);
    assert.deepEqual((await sessionSentences(db, sessions[0].id)).map((s) => s.text), ["Bonjour.", "Encore."]);
    // Nothing is saved after the end, and no session is created for it.
    assert.deepEqual(await rec.save([{ text: "Tard.", start: 9, end: 10 }], null), [{ text: "Tard.", start: 9, end: 10 }]);
    assert.equal((await sessionSentences(db, sessions[0].id)).length, 2);
  } finally {
    await db.destroy();
  }
});

test("a recording that heard nothing leaves no session", async () => {
  const db = await open();
  try {
    const rec = new LiveRecording(() => db, start, new LiveClips(new PcmRing(16000)));
    await rec.end();
    assert.deepEqual(await rec.save(cues, null), cues);
    assert.deepEqual(await listSessions(db, ["bfm"]), []);
  } finally {
    await db.destroy();
  }
});

test("liveSessionStart names a known station, and an unknown one by the window's title and its address", () => {
  const known = { url: "https://x/live.mp3", lang: "fr", id: "st-1", name: "BFM Business", kind: "radio" as const };
  assert.deepEqual(liveSessionStart("fr", known.url, known, { title: "ignored", kind: "tv" }), { kind: "radio", stationId: "st-1", stationName: "BFM Business", lang: "fr" });
  assert.deepEqual(liveSessionStart("ar", "https://y/tv.m3u8", undefined, { title: "Al Jazeera", kind: "tv" }), { kind: "tv", stationId: "https://y/tv.m3u8", stationName: "Al Jazeera", lang: "ar" });
  assert.deepEqual(liveSessionStart("fr", undefined, undefined, undefined), { kind: "radio", stationId: null, stationName: null, lang: "fr" });
  // What the renderer sends is checked.
  assert.deepEqual(liveSessionStart("fr", "https://z/a.mp3", undefined, { title: 42, kind: "film" }), { kind: "radio", stationId: "https://z/a.mp3", stationName: null, lang: "fr" });
  assert.equal(liveSessionStart("fr", "https://z/a.mp3", undefined, { title: "x".repeat(500), kind: "radio" }).stationName?.length, 200);
});

test("ending a recording logs the minutes listened as today's activity", async () => {
  const db = await open();
  try {
    const rec = new LiveRecording(() => db, start, new LiveClips(new PcmRing(16000)));
    await rec.save(cues, null);
    await rec.end();
    const [session] = await listSessions(db, ["bfm"]);
    const rows = await db.selectFrom("activity").selectAll().execute();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "listen");
    assert.equal(rows[0].ref, session.id);
    assert.ok(rows[0].amount >= 0 && rows[0].amount < 1);
    await rec.end();
    assert.equal((await db.selectFrom("activity").selectAll().execute()).length, 1, "ending twice logs once");
  } finally {
    await db.destroy();
  }
});

test("a recording says when it has logged the minutes listened", async () => {
  const db = await open();
  try {
    let logged = 0;
    const rec = new LiveRecording(() => db, start, new LiveClips(new PcmRing(16000)), () => logged++);
    await rec.save(cues, null);
    await rec.end();
    assert.equal(logged, 1);
    await rec.end();
    assert.equal(logged, 1, "only once");
    const silent = new LiveRecording(() => db, start, new LiveClips(new PcmRing(16000)), () => logged++);
    await silent.end();
    assert.equal(logged, 1, "nothing heard, nothing logged");
  } finally {
    await db.destroy();
  }
});

test("a recording keeps translations of its own station's sentences, and says when its session starts and ends", async () => {
  const db = await open();
  try {
    let changes = 0;
    const rec = new LiveRecording(() => db, start, new LiveClips(new PcmRing(16000)), () => undefined, () => changes++);
    await rec.translated("bfm", "en", { "Bonjour.": "Hello." }); // no session yet: nothing to keep
    await rec.save(cues, null);
    assert.equal(changes, 1, "the session started");
    await rec.translated("other", "en", { "Bonjour.": "Wrong." });
    await rec.translated("bfm", "en", { "Bonjour.": "Hello." });
    const [session] = await listSessions(db, ["bfm"]);
    assert.equal(session.target, "en");
    assert.deepEqual((await sessionSentences(db, session.id)).map((s) => s.translation), ["Hello."]);
    await rec.end();
    assert.equal(changes, 2, "the session ended");
  } finally {
    await db.destroy();
  }
});
