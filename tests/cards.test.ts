import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely, sql } from "kysely";
import { Migrator } from "kysely/migration";
import { DatabaseSync } from "node:sqlite";
import { createEmptyCard } from "ts-fsrs";
import { nodeSqliteDialect } from "../electron/db/node-sqlite-dialect";
import { migrationProvider } from "../electron/db/migrations";
import type { DB } from "../electron/db";
import { openDb } from "../electron/db/index";
import { addCard, cardExamples, cardsWithExamples, clipOf, counts, deleteCard, dueQueue, editCard, fillTranslation, listCards, liveExampleSentences, previewIntervals, savedSurfaces, review, setSuspended } from "../electron/cards";
import { addSentences, startSession } from "../electron/live-history";
import type { NewCard } from "../shared/cards";
import { normKey, studyDay, studyDayStart } from "../shared/cards";

const open = () => openDb(join(mkdtempSync(join(tmpdir(), "readr-cards-")), "readr.db"));
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m);

const card = (form: string, sentence = `Un ${form}.`, lang = "fr"): NewCard => ({
  lang,
  form,
  translation: `t-${form}`,
  definition: null,
  example: { sentence, sentenceTranslation: null, sourceKind: "article", sourceId: null, sourceTitle: null, sourceUrl: null },
});

test("reviewing a card that no longer exists returns null and logs nothing", async () => {
  const db = await open();
  try {
    assert.equal(await review(db, "no-such-card", 3, at(9, 10)), null);
    const { n } = await db.selectFrom("reviews").select((eb) => eb.fn.countAll<number>().as("n")).executeTakeFirstOrThrow();
    assert.equal(Number(n), 0);
  } finally {
    await db.destroy();
  }
});

test("normKey matches sidecar cases", () => {
  assert.equal(normKey("  Mettre  en Œuvre "), "mettre en œuvre");
  assert.equal(normKey("كَتَبَ"), "كتب");
  assert.equal(normKey("أَحْمَد"), "احمد");
  assert.equal(normKey("كـتـاب"), "كتاب");
});

test("studyDay rolls over at 4 AM local time", () => {
  assert.equal(studyDay(at(9, 3, 59)), "2026-11-08");
  assert.equal(studyDay(at(9, 4, 0)), "2026-11-09");
  assert.equal(studyDayStart(at(9, 3, 59)), at(8, 4).getTime());
  assert.equal(studyDayStart(at(9, 4)), at(9, 4).getTime());
});

test("adding the same form twice appends an example", async () => {
  const db = await open();
  const a = await addCard(db, card("Chat"), at(8, 10));
  const b = await addCard(db, card(" chat ", "Le chat dort."), at(8, 11));
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.card.id, a.card.id);
  const ex = await db.selectFrom("card_examples").select("sentence").where("card_id", "=", a.card.id).orderBy("at").execute();
  assert.deepEqual(ex.map((e) => e.sentence), ["Un Chat.", "Le chat dort."]);
  assert.equal((await db.selectFrom("cards").select("id").execute()).length, 1);
  await db.destroy();
});

test("a new card is due from the start of the study day and gets a script-corrected language", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("كتاب", "هذا كتاب.", "fr"), at(9, 2));
  assert.equal(c.lang, "ar");
  assert.equal(c.due, studyDayStart(at(9, 2)));
  assert.equal(c.isNew, true);
  assert.equal((await addCard(db, card("x", "x", ""), at(9, 2))).card.lang, "und", "never empty");
  await db.destroy();
});

test("review schedules with ts-fsrs and logs the rating", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("chat"), at(8, 9));
  const now = at(8, 10);
  const r = await review(db, c.id, 3, now);
  assert.ok(r.due > now.getTime());
  assert.equal(r.isNew, false);
  const logs = await db.selectFrom("reviews").selectAll().execute();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].rating, 3);
  assert.equal(logs[0].reviewed_at, now.getTime());
  assert.equal(JSON.parse(logs[0].log_json).rating, 3);
  await db.destroy();
});

test("review is atomic", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("chat"), at(8, 9));
  const before = await db.selectFrom("cards").selectAll().where("id", "=", c.id).executeTakeFirstOrThrow();
  await sql`create trigger no_reviews before insert on reviews begin select raise(abort, 'disk full'); end`.execute(db);
  await assert.rejects(review(db, c.id, 3, at(8, 10)), /disk full/);
  const after = await db.selectFrom("cards").selectAll().where("id", "=", c.id).executeTakeFirstOrThrow();
  assert.equal(after.fsrs_json, before.fsrs_json);
  assert.equal(after.due, before.due);
  assert.equal(after.is_new, 1);
  await db.destroy();
});

test("day boundary at 4 AM", async () => {
  const db = await open();
  for (const f of ["a", "b", "c", "d", "e"]) await addCard(db, card(f), at(8, 9, Number(f.charCodeAt(0)) - 90));
  const newOnes = async (now: Date) => (await dueQueue(db, "fr", now, 2)).filter((c) => c.isNew);
  const q = await newOnes(at(8, 10));
  assert.deepEqual(q.map((c) => c.form), ["a", "b"]);
  for (const c of q) await review(db, c.id, 1, at(8, 10, 5)); // Again: back within minutes
  assert.equal((await newOnes(at(9, 3, 59))).length, 0);
  assert.deepEqual(await counts(db, "fr", at(9, 3, 59), 2), { due: 2, new: 0, nextDueToday: null });
  assert.equal((await newOnes(at(9, 4))).length, 2);
  assert.deepEqual(await counts(db, "fr", at(9, 4), 2), { due: 2, new: 2, nextDueToday: null });
  await db.destroy();
});

test("due reviews are uncapped and oldest first, ahead of new cards", async () => {
  const db = await open();
  const forms = ["a", "b", "c", "d"];
  const ids: string[] = [];
  for (const f of forms) ids.push((await addCard(db, card(f), at(1, 9))).card.id);
  // Review in reverse, then fix the due times so the order does not depend on the scheduler.
  for (const [i, id] of [...ids].reverse().entries()) {
    await review(db, id, 3, at(2, 9, i));
    await db.updateTable("cards").set({ due: at(10, 9, i).getTime() }).where("id", "=", id).execute(); // d first, then c, b, a
  }
  await addCard(db, card("fresh"), at(3, 9));
  const q = await dueQueue(db, "fr", at(20, 9), 0);
  assert.deepEqual(q.map((c) => c.form), ["d", "c", "b", "a"]);
  const q2 = await dueQueue(db, "fr", at(20, 9), 1);
  assert.deepEqual(q2.map((c) => c.form), ["d", "c", "b", "a", "fresh"]);
  await db.destroy();
});

test("suspended cards are excluded", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("chat"), at(8, 9));
  await setSuspended(db, c.id, true);
  assert.equal((await dueQueue(db, "fr", at(8, 10), 20)).length, 0);
  assert.deepEqual(await counts(db, "fr", at(8, 10), 20), { due: 0, new: 0, nextDueToday: null });
  await setSuspended(db, c.id, false);
  assert.equal((await dueQueue(db, "fr", at(8, 10), 20)).length, 1);
  await db.destroy();
});

test("delete cascades; edit changes translation and definition only; list searches", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("chat"), at(8, 9));
  await addCard(db, card("chien"), at(8, 9, 1));
  await review(db, c.id, 3, at(8, 10));
  await editCard(db, c.id, { translation: "cat", definition: "a pet" });
  const [edited] = await listCards(db, "fr", "CHA");
  assert.equal(edited.form, "chat");
  assert.equal(edited.translation, "cat");
  assert.equal(edited.definition, "a pet");
  assert.equal((await listCards(db, "fr")).length, 2);
  assert.equal((await listCards(db, "fr", "pet")).length, 0, "searches form and translation, not definition");
  await deleteCard(db, c.id);
  assert.equal((await db.selectFrom("card_examples").select("id").execute()).length, 1);
  assert.equal((await db.selectFrom("reviews").select("id").execute()).length, 0);
  await db.destroy();
});

test("searching cards matches % and _ literally", async () => {
  const db = await open();
  try {
    await addCard(db, { ...card("moitié"), translation: "50% off" }, at(8, 9));
    await addCard(db, { ...card("axb"), translation: "t-axb" }, at(8, 9, 1));
    await addCard(db, { ...card("cinquante"), translation: "50 of them" }, at(8, 9, 2));
    assert.deepEqual((await listCards(db, "fr", "50%")).map((c) => c.form), ["moitié"]);
    assert.deepEqual((await listCards(db, "fr", "a_b")).map((c) => c.form), []);
  } finally {
    await db.destroy();
  }
});

test("migration 0004 re-creates unreviewed legacy cards as FSRS-7 cards and leaves reviewed ones", async () => {
  const raw = new DatabaseSync(join(mkdtempSync(join(tmpdir(), "readr-mig-")), "readr.db"));
  raw.exec("pragma foreign_keys = on;");
  const db = new Kysely<DB>({ dialect: nodeSqliteDialect(raw) });
  const migrator = new Migrator({ db, provider: migrationProvider });
  assert.equal((await migrator.migrateTo("0003-articles-listed")).error, undefined);
  const row = (id: string, fsrs: object | string, due: number) => ({
    id, lang: "fr", form: id, form_key: id, translation: "", definition: null, created_at: 1000, suspended: 0, fsrs_json: typeof fsrs === "string" ? fsrs : JSON.stringify(fsrs), due, is_new: 1,
  });
  const legacyReviewed = { ...createEmptyCard(new Date(1000)), reps: 2, state: 2, stability: 5 };
  await db.insertInto("cards").values([row("fresh", createEmptyCard(new Date(1000)), 777), row("reviewed", legacyReviewed, 888), row("broken", "not json", 999)]).execute();

  assert.equal((await migrator.migrateToLatest()).error, undefined);
  const stored = Object.fromEntries((await db.selectFrom("cards").select(["id", "fsrs_json", "due"]).execute()).map((c) => [c.id, c]));
  const fresh = JSON.parse(stored.fresh.fsrs_json);
  assert.equal(fresh.scheduleStatus, "new");
  assert.equal(fresh.cardId, "fresh");
  assert.equal(typeof fresh.stabilityFast, "number");
  assert.equal(Date.parse(fresh.dueAt), 1000, "made as addCard makes one: at its creation");
  assert.equal(stored.fresh.due, 777);
  assert.equal(JSON.parse(stored.reviewed.fsrs_json).reps, 2, "reviewed state is kept as it was");
  assert.equal(JSON.parse(stored.reviewed.fsrs_json).scheduleStatus, undefined);
  assert.equal(JSON.parse(stored.broken.fsrs_json).scheduleStatus, "new", "unreadable state is reset");
  await db.destroy();
});

test("a migrated card can be reviewed, and a kept legacy one is refused clearly", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("chat"), at(8, 9));
  const stored = JSON.parse((await db.selectFrom("cards").select("fsrs_json").where("id", "=", c.id).executeTakeFirstOrThrow()).fsrs_json);
  assert.equal(stored.cardId, c.id);
  await review(db, c.id, 3, at(8, 10));
  const again = await review(db, c.id, 3, at(12, 10)); // reloads dates from JSON
  assert.ok(again.due > at(12, 10).getTime());
  await db.updateTable("cards").set({ fsrs_json: JSON.stringify({ ...createEmptyCard(), reps: 3 }) }).where("id", "=", c.id).execute();
  await assert.rejects(review(db, c.id, 3, at(13, 10)), /pre-FSRS-7/);
  await db.destroy();
});

test("an out-of-range span is dropped", async () => {
  const db = await open();
  const ex = (span: [number, number]) => ({ ...card("chat", "Un chat.").example, span });
  await addCard(db, { ...card("chat"), example: ex([3, 7]) }, at(8, 9));
  await addCard(db, { ...card("chat"), example: ex([3, 99]) }, at(8, 9, 1));
  await addCard(db, { ...card("chat"), example: ex([5, 2]) }, at(8, 9, 2));
  const spans = await db.selectFrom("card_examples").select(["span_start", "span_end"]).orderBy("at").execute();
  assert.deepEqual(spans.map((s) => [s.span_start, s.span_end]), [[3, 7], [null, null], [null, null]]);
  await db.destroy();
});

test("counts says when a learning card comes back later today", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("chat"), at(8, 9));
  const r = await review(db, c.id, 1, at(8, 10)); // Again: due in minutes
  assert.deepEqual(await counts(db, "fr", at(8, 10), 20), { due: 0, new: 0, nextDueToday: r.due });
  assert.ok(r.due < at(9, 4).getTime());
  assert.equal((await counts(db, "fr", new Date(r.due), 20)).nextDueToday, null);
  await db.destroy();
});

test("fillTranslation fills an empty translation and never replaces one", async () => {
  const db = await open();
  const { card: c } = await addCard(db, { ...card("chat"), translation: "" }, at(8, 10));
  assert.equal(await fillTranslation(db, c.id, "cat"), true);
  assert.equal(await fillTranslation(db, c.id, "kitty"), false);
  assert.equal((await listCards(db, "fr")).find((x) => x.id === c.id)?.translation, "cat");
  assert.equal(await fillTranslation(db, "missing", "x"), false);
});

test("a review is logged as today's activity, in the review's own transaction", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("chien"), at(8, 9));
  await review(db, c.id, 3, at(8, 10));
  const rows = await db.selectFrom("activity").select(["kind", "ref", "amount", "at"]).execute();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ kind: "review", ref: c.id, amount: 1, at: at(8, 10).getTime() }]);
  // A review that fails leaves no activity behind.
  await sql`create trigger no_reviews before insert on reviews begin select raise(abort, 'disk full'); end`.execute(db);
  await assert.rejects(review(db, c.id, 3, at(8, 11)), /disk full/);
  assert.equal((await db.selectFrom("activity").select("id").execute()).length, 1);
  await db.destroy();
});

test("previewIntervals gives each rating's wait from the moment it was asked, as ts-fsrs would schedule it", async () => {
  const db = await open();
  const { card: c } = await addCard(db, card("maison"), at(8, 9));
  const p = await previewIntervals(db, c.id, at(8, 10));
  assert.ok(p);
  assert.ok(p[1] > 0 && p[1] < p[2] && p[2] < p[3] && p[3] < p[4], `increasing: ${JSON.stringify(p)}`);
  const reviewed = await review(db, c.id, 3, at(8, 10));
  assert.equal(reviewed!.due - at(8, 10).getTime(), p[3], "the preview is what Good then does");
  assert.equal(await previewIntervals(db, "missing", at(8, 10)), null);
  await db.destroy();
});

test("cardExamples: newest first, with the outlet's name, the span and the clip's bytes", async () => {
  const db = await open();
  await db.insertInto("articles").values({ id: "art-1", url: "https://www.lemonde.fr/a.html", lang: "fr", title: "Les archives", source: "Le Monde", kind: "article", added_at: 0, summary_json: null, body_json: null }).execute();
  const session = await startSession(db, { kind: "radio", stationId: "st", stationName: "France Culture", lang: "fr" }, at(8, 8));
  const [live] = await addSentences(db, session, [{ text: "Le chat dort.", start: 1 }]);
  const base = card("chat", "Un chat noir.");
  const { card: c } = await addCard(db, { ...base, example: { ...base.example, sourceId: "art-1", sourceTitle: "Les archives", sourceUrl: "https://www.lemonde.fr/a.html", span: [3, 7], at: at(3, 9).getTime() } }, at(8, 9));
  await addCard(db, { ...base, example: { sentence: "Le chat dort.", sentenceTranslation: "The cat sleeps.", sourceKind: "radio", sourceId: "st", sourceTitle: "France Culture", sourceUrl: "http://radio.example/stream", span: [3, 7], liveSentenceId: live, at: at(8, 8, 1).getTime() } }, at(8, 9), new Uint8Array([79, 103, 103, 83]));
  await addCard(db, { ...base, example: { ...base.example, sentence: "Chat perché.", sourceUrl: "https://example.org/x", at: at(1, 9).getTime() } }, at(8, 9));
  const ex = await cardExamples(db, c.id);
  assert.deepEqual(ex.map((e) => e.sentence), ["Le chat dort.", "Un chat noir.", "Chat perché."]);
  assert.equal(ex[0].sourceName, "France Culture");
  assert.equal(ex[0].sentenceTranslation, "The cat sleeps.");
  assert.deepEqual([...(ex[0].clip ?? [])], [79, 103, 103, 83]);
  assert.deepEqual(ex[0].span, [3, 7]);
  assert.equal(ex[1].sourceName, "Le Monde");
  assert.equal(ex[1].clip, null);
  assert.equal(ex[2].sourceName, "example.org", "no saved article: the site's domain");
  assert.equal(ex[2].span, null);
  // A live example names its sentence and the session it was heard in (to open that transcript).
  assert.equal(ex[0].liveSentenceId, live);
  assert.equal(ex[0].liveSessionId, session);
  assert.equal(ex[1].liveSessionId, null);
  assert.equal(ex[1].liveSentenceId, null);
  assert.deepEqual(await cardExamples(db, "missing"), []);
  await db.destroy();
});

test("cardsWithExamples: a language's cards A to Z, each with its examples; liveExampleSentences lists what was heard", async () => {
  const db = await open();
  const session = await startSession(db, { kind: "tv", stationId: "f24", stationName: "France 24", lang: "fr" }, at(8, 8));
  const [live] = await addSentences(db, session, [{ text: "Le chat dort.", start: 1 }]);
  await addCard(db, card("zèbre"), at(8, 9));
  const { card: chat } = await addCard(db, card("chat"), at(8, 9));
  await addCard(db, { ...card("chat"), example: { sentence: "Le chat dort.", sentenceTranslation: null, sourceKind: "tv", sourceId: "f24", sourceTitle: "France 24", sourceUrl: null, liveSentenceId: live, at: at(8, 8, 5).getTime() } }, at(8, 9));
  await addCard(db, card("كتاب", "هذا كتاب.", "ar"), at(8, 9));
  const all = await cardsWithExamples(db, "fr");
  assert.deepEqual(all.map((c) => c.form), ["chat", "zèbre"]);
  assert.equal(all[0].id, chat.id);
  assert.deepEqual(all[0].examples.map((e) => e.sentence).sort(), ["Le chat dort.", "Un chat."]);
  assert.equal(all[1].examples.length, 1);
  assert.deepEqual(await liveExampleSentences(db), ["Le chat dort."]);
  await db.destroy();
});

test("savedSurfaces: the forms and each example's one-word phrase as written, lowercased, for one language", async () => {
  const db = await open();
  const ex = (form: string, sentence: string, span: [number, number] | null, lang = "fr"): NewCard => ({ ...card(form, sentence, lang), example: { ...card(form, sentence, lang).example, span } });
  await addCard(db, ex("manger", "Il Mange une pomme.", [3, 8]), at(8, 9));
  await addCard(db, ex("manger", "Ils mangeaient tard.", [4, 14]), at(8, 9));
  await addCard(db, ex("mettre en cause", "Il a été mis en cause.", [9, 21]), at(8, 9)); // a phrase: only its form
  await addCard(db, ex("chat", "Un chat.", null), at(8, 9));
  await addCard(db, ex("مفاوضات", "قال إن المفاوضات ستستأنف.", [7, 16], "ar"), at(8, 9));
  assert.deepEqual((await savedSurfaces(db, "fr")).sort(), ["chat", "mange", "mangeaient", "manger", "mettre en cause"]);
  assert.deepEqual((await savedSurfaces(db, "ar")).sort(), ["المفاوضات", "مفاوضات"].sort());
  await db.destroy();
});

test("cardsWithExamples can leave the clips' bytes in the database; clipOf fetches one", async () => {
  const db = await open();
  const session = await startSession(db, { kind: "radio", stationId: "st", stationName: "France Culture", lang: "fr" }, at(8, 8));
  const [live] = await addSentences(db, session, [{ text: "Le chat dort.", start: 1 }]);
  await addCard(db, { ...card("chat"), example: { sentence: "Le chat dort.", sentenceTranslation: null, sourceKind: "radio", sourceId: "st", sourceTitle: "France Culture", sourceUrl: null, liveSentenceId: live } }, at(8, 9), new Uint8Array([1, 2, 3]));
  const [light] = await cardsWithExamples(db, "fr", { clips: false });
  assert.equal(light.examples[0].clip, null);
  assert.equal(light.examples[0].hasClip, true);
  assert.deepEqual([...((await clipOf(db, light.examples[0].id)) ?? [])], [1, 2, 3]);
  assert.equal(await clipOf(db, "missing"), null);
  const [full] = await cardsWithExamples(db, "fr");
  assert.deepEqual([...(full.examples[0].clip ?? [])], [1, 2, 3]);
  await db.destroy();
});
