import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLIP_MAX_SAMPLES, LiveClips, PcmRing, clipSpan, encodeOpus } from "../electron/clips";
import { ffmpegPath } from "../electron/ffmpeg-source";
import { openDb } from "../electron/db/index";
import { addCard } from "../electron/cards";
import { addSentences, startSession } from "../electron/live-history";

/** Samples numbered from `from`, so a slice shows exactly which samples it holds. */
const ramp = (from: number, n: number) => Int16Array.from({ length: n }, (_, i) => (from + i) % 30000);

test("ring returns exact samples", () => {
  const ring = new PcmRing(10);
  ring.push(ramp(0, 4));
  ring.push(ramp(4, 4));
  ring.push(ramp(8, 4)); // wraps: samples 0 and 1 are overwritten
  assert.equal(ring.count, 12);
  assert.deepEqual([...ring.slice(2, 12)!], [...ramp(2, 10)]);
  assert.deepEqual([...ring.slice(5, 9)!], [...ramp(5, 4)]);
  assert.deepEqual([...ring.slice(7, 7)!], []);
});

test("ring returns null when overwritten", () => {
  const ring = new PcmRing(10);
  ring.push(ramp(0, 25));
  assert.equal(ring.slice(14, 20), null, "sample 14 was overwritten");
  assert.deepEqual([...ring.slice(15, 25)!], [...ramp(15, 10)]);
  assert.equal(ring.slice(20, 26), null, "sample 25 hasn't been heard yet");
  assert.equal(ring.slice(-1, 3), null);
  assert.equal(ring.slice(22, 21), null);
});

test("a chunk longer than the ring keeps its newest samples", () => {
  const ring = new PcmRing(8);
  ring.push(ramp(0, 20));
  assert.equal(ring.count, 20);
  assert.deepEqual([...ring.slice(12, 20)!], [...ramp(12, 8)]);
  assert.equal(ring.slice(11, 20), null);
});

test("the ring takes no memory until audio arrives, and release() frees it", () => {
  const ring = new PcmRing(10);
  assert.equal(ring.allocated, false);
  assert.equal(ring.slice(0, 0), null);
  ring.push(ramp(0, 6));
  assert.equal(ring.allocated, true);
  ring.release();
  assert.equal(ring.allocated, false);
  assert.equal(ring.slice(2, 6), null, "released audio is gone");
  assert.equal(ring.count, 6, "numbering carries on");
  ring.push(ramp(6, 4));
  assert.deepEqual([...ring.slice(6, 10)!], [...ramp(6, 4)]);
  assert.equal(ring.slice(5, 10), null);
});

test("LiveClips.release forgets the sentences' audio", () => {
  const clips = new LiveClips(new PcmRing(16000));
  clips.push(ramp(0, 8000));
  clips.remember(["a"], { startSample: 0, endSample: 4000 });
  assert.ok(clips.pcm("a"));
  clips.release();
  assert.equal(clips.pcm("a"), null);
});

test("clipSpan pads and caps", () => {
  // 2 s segment → 3 s, half a second each side.
  assert.deepEqual(clipSpan({ startSample: 160000, endSample: 192000 }), { from: 152000, to: 200000 });
  // 20 s segment → 12 s, centred on the segment.
  const long = clipSpan({ startSample: 160000, endSample: 480000 });
  assert.equal(long.to - long.from, CLIP_MAX_SAMPLES);
  assert.equal(long.from, 320000 - 96000);
  // Never before the first sample.
  assert.deepEqual(clipSpan({ startSample: 1000, endSample: 33000 }), { from: 0, to: 41000 });
});

test("clip unavailable after reconnect or beyond buffer", async () => {
  // A session's audio, then a reconnect: the older segment's audio is gone.
  const clips = new LiveClips(new PcmRing(16000 * 10));
  clips.push(ramp(0, 16000 * 3));
  clips.remember(["before"], { startSample: 8000, endSample: 40000 });
  assert.ok(clips.pcm("before"), "available before the reconnect");
  clips.reset();
  clips.push(ramp(0, 16000 * 3));
  assert.equal(clips.pcm("before"), null);
  assert.equal(await clips.clip("before"), null);

  // Beyond the buffer: 10 s of ring, a segment heard 20 s ago.
  clips.remember(["old"], { startSample: clips.position, endSample: clips.position + 16000 });
  clips.push(ramp(0, 16000 * 20));
  assert.equal(clips.pcm("old"), null);
  assert.equal(clips.pcm("never-heard"), null);

  // The card is still made, with no audio, and says so.
  const db = await openDb(join(mkdtempSync(join(tmpdir(), "readr-clips-")), "readr.db"));
  try {
    const session = await startSession(db, { kind: "radio", stationId: "s1", stationName: "BFM Business", lang: "fr" }, new Date(2026, 10, 9));
    const [sentenceId] = await addSentences(db, session, [{ text: "La bourse monte.", start: 1, end: 2 }]);
    const added = await addCard(
      db,
      {
        lang: "fr",
        form: "bourse",
        translation: "",
        definition: null,
        example: { sentence: "La bourse monte.", sentenceTranslation: null, sourceKind: "radio", sourceId: "s1", sourceTitle: "BFM Business", sourceUrl: null, liveSentenceId: sentenceId },
      },
      new Date(2026, 10, 9),
      await clips.clip(sentenceId),
    );
    assert.equal(added.clip, "unavailable");
    const ex = await db.selectFrom("card_examples").select(["live_sentence_id", "clip"]).executeTakeFirstOrThrow();
    assert.equal(ex.live_sentence_id, sentenceId);
    assert.equal(ex.clip, null);
  } finally {
    await db.destroy();
  }
});

test("a card from a live sentence keeps its clip; one from an article reports none", async () => {
  const db = await openDb(join(mkdtempSync(join(tmpdir(), "readr-clips-")), "readr.db"));
  try {
    const session = await startSession(db, { kind: "tv", stationId: "c1", stationName: "Euronews", lang: "fr" }, new Date(2026, 10, 9));
    const [sentenceId] = await addSentences(db, session, [{ text: "Il pleut.", start: 1, end: 2 }]);
    const example = { sentence: "Il pleut.", sentenceTranslation: null, sourceKind: "tv" as const, sourceId: "c1", sourceTitle: "Euronews", sourceUrl: null };
    const clip = Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 0, 255]);
    const saved = await addCard(db, { lang: "fr", form: "pleuvoir", translation: "", definition: null, example: { ...example, liveSentenceId: sentenceId } }, new Date(2026, 10, 9), clip);
    assert.equal(saved.clip, "saved");
    const row = await db.selectFrom("card_examples").select(["clip", "live_sentence_id"]).executeTakeFirstOrThrow();
    assert.deepEqual([...row.clip!], [...clip]);
    assert.equal(row.live_sentence_id, sentenceId);

    // An id that names no live sentence isn't kept (nothing would ever protect it from pruning).
    const unknown = await addCard(db, { lang: "fr", form: "pluie", translation: "", definition: null, example: { ...example, liveSentenceId: "00000000-0000-4000-8000-000000000000" } }, new Date(2026, 10, 9), clip);
    assert.equal(unknown.clip, "unavailable");
    const second = await db.selectFrom("card_examples").select(["clip", "live_sentence_id"]).where("card_id", "=", unknown.card.id).executeTakeFirstOrThrow();
    assert.equal(second.live_sentence_id, null);
    assert.equal(second.clip, null);

    const plain = await addCard(db, { lang: "fr", form: "temps", translation: "", definition: null, example: { ...example, sourceKind: "article" } }, new Date(2026, 10, 9));
    assert.equal(plain.clip, undefined);
  } finally {
    await db.destroy();
  }
});

const hasFfmpeg = spawnSync(ffmpegPath(), ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout?.includes("libopus") ?? false;

test("encodeOpus produces ogg", { skip: hasFfmpeg ? false : "ffmpeg with libopus isn't installed: Opus encoding can't be checked" }, async () => {
  // Three seconds of a 220 Hz tone.
  const pcm = Int16Array.from({ length: 48000 }, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * 220 * i) / 16000)));
  const ogg = await encodeOpus(pcm);
  assert.equal(ogg.subarray(0, 4).toString("latin1"), "OggS");
  assert.ok(ogg.length > 1000 && ogg.length < 20000, `${ogg.length} bytes`);
});

test("encodeOpus rejects when ffmpeg can't run", async () => {
  await assert.rejects(encodeOpus(new Int16Array(160), "/nonexistent/ffmpeg"));
});
