import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../electron/db/index";
import { addCard } from "../electron/cards";
import { KEEP_DAYS, addSentences, closeDangling, endSession, getSession, listSessions, prune, saveTranslations, sessionSentences, startSession } from "../electron/live-history";

const open = () => openDb(join(mkdtempSync(join(tmpdir(), "readr-live-history-")), "readr.db"));
const DAY = 24 * 60 * 60 * 1000;
const now = new Date(2026, 10, 9, 12);
const daysAgo = (n: number) => new Date(now.getTime() - n * DAY);
const cue = (text: string, start: number) => ({ text, start, end: start + 1 });

test("a session keeps its sentences in order, and ends", async () => {
  const db = await open();
  try {
    const id = await startSession(db, { kind: "radio", stationId: "bfm", stationName: "BFM Business", lang: "fr" }, daysAgo(1));
    const ids = await addSentences(db, id, [cue("Bonjour.", 3), cue("Il est midi.", 4.5)]);
    await addSentences(db, id, [cue("La bourse.", 9)]);
    assert.equal(ids.length, 2);
    assert.notEqual(ids[0], ids[1]);
    assert.deepEqual(
      (await sessionSentences(db, id)).map((s) => [s.text, s.t]),
      [["Bonjour.", 3], ["Il est midi.", 4.5], ["La bourse.", 9]],
    );
    assert.equal((await sessionSentences(db, id))[0].id, ids[0]);
    await endSession(db, id, now);
    const [s] = await listSessions(db, ["bfm"]);
    assert.equal(s.id, id);
    assert.equal(s.kind, "radio");
    assert.equal(s.stationName, "BFM Business");
    assert.equal(s.endedAt, now.getTime());
    assert.deepEqual(await listSessions(db, ["elsewhere"]), []);
    assert.deepEqual(await addSentences(db, id, []), []);
  } finally {
    await db.destroy();
  }
});

test("listSessions is newest first", async () => {
  const db = await open();
  try {
    const a = await startSession(db, { kind: "tv", stationId: "c", stationName: "Euronews", lang: "fr" }, daysAgo(3));
    const b = await startSession(db, { kind: "tv", stationId: "c", stationName: "Euronews", lang: "fr" }, daysAgo(1));
    assert.deepEqual((await listSessions(db, ["c"])).map((s) => s.id), [b, a]);
  } finally {
    await db.destroy();
  }
});

test("prune keeps referenced sentences", async () => {
  assert.equal(KEEP_DAYS, 30);
  const db = await open();
  try {
    const station = { kind: "radio" as const, stationId: "bfm", stationName: "BFM Business", lang: "fr" };
    const old = await startSession(db, station, daysAgo(31));
    const [kept, gone] = await addSentences(db, old, [cue("La bourse monte.", 1), cue("Il pleut.", 2)]);
    const oldUnused = await startSession(db, station, daysAgo(40));
    await addSentences(db, oldUnused, [cue("Rien.", 1)]);
    const recent = await startSession(db, station, daysAgo(29));
    await addSentences(db, recent, [cue("Encore.", 1), cue("Toujours.", 2)]);

    await addCard(
      db,
      {
        lang: "fr",
        form: "bourse",
        translation: "",
        definition: null,
        example: { sentence: "La bourse monte.", sentenceTranslation: null, sourceKind: "radio", sourceId: "bfm", sourceTitle: "BFM Business", sourceUrl: null, liveSentenceId: kept },
      },
      daysAgo(31),
    );

    const removed = await prune(db, now);
    assert.deepEqual(removed, { sessions: 1, sentences: 2 });
    assert.deepEqual((await sessionSentences(db, old)).map((s) => s.id), [kept]);
    assert.ok(!(await sessionSentences(db, old)).some((s) => s.id === gone));
    assert.deepEqual(await sessionSentences(db, oldUnused), []);
    assert.deepEqual((await sessionSentences(db, recent)).map((s) => s.text), ["Encore.", "Toujours."]);
    assert.deepEqual((await listSessions(db, ["bfm"])).map((s) => s.id).sort(), [old, recent].sort());

    // Pruning again changes nothing.
    assert.deepEqual(await prune(db, now), { sessions: 0, sentences: 0 });
  } finally {
    await db.destroy();
  }
});

test("listSessions takes several station ids (a station's id and its stream address); getSession reads one", async () => {
  const db = await open();
  try {
    const saved = await startSession(db, { kind: "radio", stationId: "fc", stationName: "France Culture", lang: "fr" }, daysAgo(2));
    const tried = await startSession(db, { kind: "radio", stationId: "http://radio.example/fc.mp3", stationName: "France Culture", lang: "fr" }, daysAgo(1));
    await startSession(db, { kind: "radio", stationId: "other", stationName: "Other", lang: "fr" }, daysAgo(1));
    assert.deepEqual((await listSessions(db, ["fc", "http://radio.example/fc.mp3"])).map((s) => s.id), [tried, saved]);
    assert.deepEqual(await listSessions(db, []), []);
    const s = await getSession(db, saved);
    assert.equal(s?.stationName, "France Culture");
    assert.equal(s?.startedAt, daysAgo(2).getTime());
    assert.equal(await getSession(db, "missing"), null);
  } finally {
    await db.destroy();
  }
});

test("closeDangling ends sessions a crash left open, at their last sentence", async () => {
  const db = await open();
  try {
    const station = { kind: "radio" as const, stationId: "bfm", stationName: "BFM Business", lang: "fr" };
    const spoke = await startSession(db, station, daysAgo(2));
    await addSentences(db, spoke, [cue("Bonjour.", 3), cue("La bourse.", 95.5)]);
    const silent = await startSession(db, station, daysAgo(1));
    const ended = await startSession(db, station, daysAgo(3));
    await endSession(db, ended, daysAgo(2));
    assert.equal(await closeDangling(db), 2);
    assert.equal((await getSession(db, spoke))?.endedAt, daysAgo(2).getTime() + 95_500);
    assert.equal((await getSession(db, silent))?.endedAt, daysAgo(1).getTime());
    assert.equal((await getSession(db, ended))?.endedAt, daysAgo(2).getTime(), "an ended session is left alone");
    assert.equal(await closeDangling(db), 0);
  } finally {
    await db.destroy();
  }
});

test("saveTranslations keeps a session's translations in its one target language", async () => {
  const db = await open();
  try {
    const id = await startSession(db, { kind: "radio", stationId: "bfm", stationName: "BFM Business", lang: "fr" }, daysAgo(1));
    await addSentences(db, id, [cue("Bonjour.", 1), cue("Il pleut.", 2)]);
    assert.equal((await getSession(db, id))?.target, null);
    await saveTranslations(db, id, "en", { "Bonjour.": "Hello.", "Absent.": "Missing." });
    await saveTranslations(db, id, "de", { "Il pleut.": "Es regnet." }); // another target: not kept
    await saveTranslations(db, id, "en", { "Bonjour.": "Hi.", "Il pleut.": "It is raining." }); // a kept one isn't replaced
    assert.equal((await getSession(db, id))?.target, "en");
    assert.deepEqual((await sessionSentences(db, id)).map((s) => s.translation), ["Hello.", "It is raining."]);
    await saveTranslations(db, "missing", "en", { "Bonjour.": "Hello." });
  } finally {
    await db.destroy();
  }
});
