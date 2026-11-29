import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module from "node:module";
import { sql } from "kysely";
import { Kysely } from "kysely";
import { DatabaseSync } from "node:sqlite";
import { Migrator } from "kysely/migration";
import { openDb, withTx } from "../electron/db/index";
import { nodeSqliteDialect } from "../electron/db/node-sqlite-dialect";
import { migrationProvider } from "../electron/db/migrations";
import type { DB } from "../electron/db/schema";
import { importJsonLibrary } from "../electron/db/migrate-json";
import { legacyVocabOrigin } from "../electron/lang-hints";
import { articleIdFor, createLibrary } from "../electron/library";
import { LibraryStartup } from "../electron/library-startup";
import { normKey } from "../shared/cards";
import { cardExamples, cardsWithExamples } from "../electron/cards";
import type { Article, ArticleSummary } from "../shared/types";

// store.ts only needs Electron for the user-data folder; point it at a temp one.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "readr-library-store-"));
const load = (Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown })._load;
(Module as unknown as { _load: typeof load })._load = function (request, ...rest) {
  if (request === "electron") return { app: { getPath: () => userData } };
  return load.call(this, request, ...rest);
};
const store = require("../electron/store") as typeof import("../electron/store");

/** Every example of these languages' cards, as the cards list reads them, with its card's form, translation and id. */
async function examplesAsShown(db: Kysely<DB>, langs: string[]) {
  const cards = (await Promise.all(langs.map((l) => cardsWithExamples(db, l)))).flat();
  return cards.flatMap((c) => c.examples.map((e) => ({ ...e, cardId: c.id, form: c.form, translation: c.translation })));
}

// ---------------------------------------------------------------- fixture

const FR_URL = "https://www.lemonde.fr/politique/article/2026/01/01/un-article.html";
const AR_URL = "https://www.aljazeera.net/news/2026/2/1/maqal";
const VIDEO_URL = "https://www.youtube.com/watch?v=abc";
const MISSING_URL = "https://www.lemonde.fr/culture/article/2026/03/03/supprime.html";

const frArticle: Article = {
  id: articleIdFor(FR_URL),
  url: FR_URL,
  source: "Le Monde",
  title: "Un titre",
  subtitle: "Un sous-titre",
  author: "A. Auteur",
  date: "2026-01-01",
  readingTime: 3,
  imageUrl: "https://img.lemonde.fr/x.jpg",
  language: "fr",
  blocks: [
    { type: "p", sentences: ["Il met la table.", "Le chat dort."] },
    { type: "q", sentences: ["Il mettait du temps.", "Le chat dort."] },
  ],
  translations: { "Le chat dort.": "The cat sleeps (legacy)." },
  translationsTo: {
    en: { "Un titre": "A title", "Il met la table.": "He sets the table.", "Le chat dort.": "The cat sleeps.", "Une phrase disparue.": "A vanished sentence." },
    de: { "Il met la table.": "Er deckt den Tisch." },
  },
  progress: 40,
  savedAt: "2026-01-01T10:00:00.000Z",
  favorite: true,
};

const arArticle: Article = {
  id: articleIdFor(AR_URL),
  url: AR_URL,
  source: "aljazeera.net",
  title: "عنوان",
  subtitle: "",
  author: "",
  date: "",
  readingTime: 1,
  imageUrl: "",
  language: "ar",
  blocks: [{ type: "p", sentences: ["قرأتُ الكِتَابَ."] }],
  translations: {},
  progress: 0,
  savedAt: "2026-02-01T10:00:00.000Z",
  cues: [[[0, 1.5]]],
};

const videoArticle: Article = {
  id: articleIdFor(VIDEO_URL),
  url: VIDEO_URL,
  source: "YouTube",
  title: "Une vidéo",
  subtitle: "",
  author: "",
  date: "",
  readingTime: 1,
  imageUrl: "",
  language: "fr",
  blocks: [{ type: "p", sentences: ["Bonjour."] }],
  translations: {},
  progress: 0,
  savedAt: "2026-03-01T10:00:00.000Z",
  kind: "video",
};

const summarize = (a: Article): ArticleSummary => {
  const { blocks: _b, translations: _t, translationsTo: _tt, cues: _c, ...rest } = a;
  return rest;
};

const vocab: unknown[] = [
  { id: "v1", word: "met", lemma: "mettre", gloss: "to put", sentence: "Il met la table.", sentenceTranslation: "He sets the table.", articleUrl: FR_URL, articleTitle: "Un titre", addedAt: "2026-01-01T11:00:00.000Z" },
  { id: "v2", word: "mettait", lemma: "Mettre", gloss: "to put", sentence: "Il mettait du temps.", sentenceTranslation: "", articleUrl: FR_URL, articleTitle: "Un titre", addedAt: "2026-01-01T12:00:00.000Z" },
  // Its article was deleted: the language comes from the source (Le Monde's host).
  { id: "v3", word: "Chats", lemma: "chat", gloss: "cat", sentence: "Les chats dorment.", sentenceTranslation: "Cats sleep.", articleUrl: MISSING_URL, articleTitle: "Supprimé", addedAt: "2026-01-02T09:00:00.000Z" },
  { id: "v4", word: "الكِتَابَ", lemma: "كِتَاب", gloss: "book", sentence: "قرأتُ الكِتَابَ.", sentenceTranslation: "I read the book.", articleUrl: AR_URL, articleTitle: "عنوان", addedAt: "2026-02-01T11:00:00.000Z", videoTime: 3 },
  // Malformed: no word.
  { id: "v5", lemma: "rien", gloss: "nothing", sentence: "", articleUrl: FR_URL, addedAt: "2026-02-02T00:00:00.000Z" },
  // Older versions saved some words with no date; nothing tells its language but the app's.
  { id: "v6", word: "Mond", lemma: "Mond", gloss: "moon", sentence: "Der Mond scheint.", sentenceTranslation: "", articleUrl: "https://unknown.example/x", articleTitle: "?", addedAt: "" },
  // An Arabic word whose article is gone, on an unknown host: its script, not the app's language, decides.
  { id: "v7", word: "لخبراء", lemma: "خبير", gloss: "expert", sentence: "قال لخبراء الاقتصاد.", sentenceTranslation: "", articleUrl: "https://unknown.example/ar", articleTitle: "؟", addedAt: "2026-02-03T00:00:00.000Z" },
];

/** Saved but never in the index (an interrupted save): kept, but not listed, as before. */
const unindexedArticle: Article = { ...frArticle, id: articleIdFor("https://www.lemonde.fr/unindexed.html"), url: "https://www.lemonde.fr/unindexed.html", title: "Non indexé", savedAt: "2026-03-15T00:00:00.000Z" };
delete (unindexedArticle as Partial<Article>).translationsTo;

/** A library folder shaped like a real one, written the way store.ts wrote it. */
function writeFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "readr-library-"));
  const lib = path.join(dir, "library");
  fs.mkdirSync(path.join(lib, "articles"), { recursive: true });
  const json = (file: string, data: unknown) => fs.writeFileSync(path.join(lib, file), JSON.stringify(data, null, 2), "utf8");
  for (const a of [frArticle, arArticle, videoArticle, unindexedArticle]) json(`articles/${a.id}.json`, a);
  fs.writeFileSync(path.join(lib, "articles", "0000corrupt.json"), '{"id": "0000corrupt", "title": ');
  json("index.json", [frArticle, arArticle, videoArticle].map(summarize));
  json("vocab.json", vocab);
  json("sources.json", [{ id: "aj", name: "Al Jazeera", lang: "ar", homepage: "https://www.aljazeera.net/", hosts: ["aljazeera.net", "www.aljazeera.net"], feeds: [] }]);
  json("stations.json", [{ id: "fip", name: "FIP", url: "https://radio.example/fip.mp3", lang: "fr" }]);
  json("channels.json", [{ id: "tv", name: "TV", url: "https://tv.example/live.m3u8", lang: "fr" }]);
  return lib;
}

/** Every file under `dir` with its bytes. */
function snapshot(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isFile()) out.set(name, fs.readFileSync(full));
  }
  return out;
}

const dbFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "readr-library-db-")), "readr.db");

const TABLES = ["meta", "articles", "translations", "cards", "card_examples", "reviews", "live_sessions", "live_sentences", "activity"] as const;

async function rowCounts(db: Awaited<ReturnType<typeof openDb>>): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    const r = await sql<{ n: number }>`select count(*) as n from ${sql.table(t)}`.execute(db);
    out[t] = Number(r.rows[0].n);
  }
  return out;
}

const NOW = new Date(2026, 10, 8, 15, 30); // 8 Nov 2026, 15:30 local

// ---------------------------------------------------------------- tests

test("normKey mirrors the sidecar's norm_key and collapses whitespace", () => {
  assert.equal(normKey("  Mettre  en Œuvre "), "mettre en œuvre");
  assert.equal(normKey("Économie"), "économie");
  assert.equal(normKey("Économie"), "économie"); // NFC
  assert.equal(normKey("أَحْمَد"), normKey("احمد"));
  assert.equal(normKey("مُزَارِع"), "مزارع");
  assert.equal(normKey("كلمـــة"), "كلمة"); // tatweel
  assert.equal(normKey("هٰذا"), "هذا"); // dagger alif
  assert.equal(normKey("إحمد"), "احمد"); // alef forms unified, as the dictionary keys are
});

test("migrates a messy library", async () => {
  const lib = writeFixture();
  const before = snapshot(lib);
  const db = await openDb(dbFile());
  const result = await importJsonLibrary(db, lib, { fallbackLang: "de", now: NOW });

  // Articles: fr, ar and the unindexed one (the video is hidden as before); skipped: the word with
  // no word and the corrupt article file.
  assert.deepEqual(result, { articles: 3, examples: 6, skipped: 2 });
  const counts = await rowCounts(db);
  assert.equal(counts.articles, 3);
  assert.equal(counts.cards, 5);
  assert.equal(counts.card_examples, 6);

  // Articles come back exactly as they were saved, translations in both targets included.
  const library = createLibrary(db);
  assert.deepEqual(await library.getArticle(frArticle.id), frArticle);
  assert.deepEqual(await library.getArticle(arArticle.id), arArticle);
  assert.equal(await library.getArticle(videoArticle.id), null);
  // The unindexed file is kept and still opens, but isn't listed (it wasn't before either).
  assert.deepEqual(await library.getArticle(unindexedArticle.id), unindexedArticle);
  assert.deepEqual((await library.listArticles()).map((a) => a.id), [arArticle.id, frArticle.id]);
  assert.deepEqual((await library.getArticle(frArticle.id))?.translationsTo, { en: frArticle.translationsTo!.en, de: frArticle.translationsTo!.de });
  const targets = await db.selectFrom("translations").select("target_lang").distinct().where("article_id", "=", frArticle.id).execute();
  assert.deepEqual(targets.map((t) => t.target_lang).sort(), ["de", "en"]);

  // Cards: the two fr "mettre" entries share one card; the missing-article entry got Le Monde's language.
  const cards = await db.selectFrom("cards").selectAll().orderBy("created_at").execute();
  assert.deepEqual(cards.map((c) => [c.lang, c.form_key]), [["fr", "mettre"], ["fr", "chat"], ["ar", "كتاب"], ["ar", "خبير"], ["de", "mond"]]);
  assert.equal(cards[4].created_at, NOW.getTime()); // no date: the import's
  const startOfToday = new Date(2026, 10, 8, 4).getTime(); // the study day starts at 4 AM
  for (const c of cards) {
    assert.equal(c.is_new, 1);
    assert.equal(c.suspended, 0);
    assert.equal(c.due, startOfToday);
    assert.equal(JSON.parse(c.fsrs_json).state, 0); // ts-fsrs State.New
  }
  assert.equal(cards[0].created_at, Date.parse("2026-01-01T11:00:00.000Z"));
  assert.equal(new Date(JSON.parse(cards[0].fsrs_json).dueAt).getTime(), Date.parse("2026-01-01T11:00:00.000Z"));
  const perCard = await db.selectFrom("card_examples").select(["card_id", "id", "source_kind", "source_id", "span_start", "span_end"]).orderBy("at").execute();
  assert.deepEqual(perCard.filter((e) => e.card_id === cards[0].id).map((e) => e.id), ["v1", "v2"]);
  assert.deepEqual({ ...perCard.find((e) => e.id === "v3") }, { card_id: cards[1].id, id: "v3", source_kind: "article", source_id: null, span_start: 4, span_end: 9 });
  assert.equal(perCard.find((e) => e.id === "v1")?.source_id, frArticle.id);

  // Every valid entry reads back, as the cards list shows it, as an example of its card.
  const examples = await examplesAsShown(db, ["fr", "ar", "de"]);
  assert.deepEqual(examples.map((e) => e.id).sort(), ["v1", "v2", "v3", "v4", "v6", "v7"]);
  const v3 = examples.find((e) => e.id === "v3")!;
  assert.deepEqual(
    { form: v3.form, translation: v3.translation, word: v3.sentence.slice(...v3.span!), sentence: v3.sentence, sentenceTranslation: v3.sentenceTranslation, sourceUrl: v3.sourceUrl, sourceTitle: v3.sourceTitle, at: v3.at },
    { form: "chat", translation: "cat", word: "chats", sentence: "Les chats dorment.", sentenceTranslation: "Cats sleep.", sourceUrl: MISSING_URL, sourceTitle: "Supprimé", at: Date.parse("2026-01-02T09:00:00.000Z") },
  );

  // The JSON files are the backup: nothing was written, changed or added.
  assert.deepEqual(snapshot(lib), before);
  await db.destroy();
});

test("import is idempotent", async () => {
  const lib = writeFixture();
  const db = await openDb(dbFile());
  await importJsonLibrary(db, lib, { fallbackLang: "fr", now: NOW });
  const first = await rowCounts(db);
  assert.equal(first.meta, 1);
  const again = await importJsonLibrary(db, lib, { fallbackLang: "fr", now: NOW });
  assert.deepEqual(again, { articles: 0, examples: 0, skipped: 0 });
  assert.deepEqual(await rowCounts(db), first);
  await db.destroy();
});

test("import failure rolls back", async () => {
  const lib = writeFixture();
  const before = snapshot(lib);
  const db = await openDb(dbFile());
  // Articles are imported first; the first card insert then throws.
  await sql`create trigger boom before insert on cards begin select raise(abort, 'disk full'); end`.execute(db);
  await assert.rejects(importJsonLibrary(db, lib, { fallbackLang: "fr", now: NOW }), /disk full/);
  const counts = await rowCounts(db);
  for (const t of TABLES) assert.equal(counts[t], 0, t);
  const done = await db.selectFrom("meta").select("value").where("key", "=", "json_import_done").executeTakeFirst();
  assert.equal(done, undefined);
  assert.deepEqual(snapshot(lib), before);
  await db.destroy();
});

test("a corrupt vocabulary file fails the upgrade instead of dropping every word", async () => {
  const lib = writeFixture();
  fs.writeFileSync(path.join(lib, "vocab.json"), "[{\"id\": \"v1\", ");
  const db = await openDb(dbFile());
  await assert.rejects(importJsonLibrary(db, lib, { fallbackLang: "fr", now: NOW }), /vocab\.json/);
  assert.equal((await rowCounts(db)).articles, 0);
  await db.destroy();
});

test("an empty or brand-new library imports nothing and is marked done", async () => {
  const lib = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "readr-library-")), "library");
  const db = await openDb(dbFile());
  assert.deepEqual(await importJsonLibrary(db, lib, { fallbackLang: "fr", now: NOW }), { articles: 0, examples: 0, skipped: 0 });
  assert.equal(fs.existsSync(lib), false);
  const done = await db.selectFrom("meta").select("value").where("key", "=", "json_import_done").executeTakeFirst();
  assert.equal(done?.value, "1");
  await db.destroy();
});

test("a legacy entry's language: saved article, then station or channel, then source host, then current language", () => {
  const hints = {
    articleLang: (url: string) => (url === FR_URL ? "fr" : undefined),
    sources: [{ hosts: ["aljazeera.net", "www.aljazeera.net"], lang: "ar" }],
    live: new Map([
      ["https://radio.example/fip.mp3", { lang: "it", kind: "radio" as const }],
      // A stream on a news source's host: the station's own language wins over the host's.
      ["https://www.aljazeera.net/live/english.m3u8", { lang: "en", kind: "tv" as const }],
    ]),
    fallback: "de",
  };
  assert.deepEqual(legacyVocabOrigin("https://www.aljazeera.net/live/english.m3u8", hints), { lang: "en", kind: "tv" });
  assert.equal(legacyVocabOrigin(FR_URL, hints).lang, "fr");
  assert.equal(legacyVocabOrigin("https://www.aljazeera.net/other", hints).lang, "ar");
  assert.equal(legacyVocabOrigin("https://radio.example/fip.mp3", hints).lang, "it");
  assert.deepEqual(legacyVocabOrigin("https://radio.example/fip.mp3", hints).kind, "radio");
  assert.equal(legacyVocabOrigin("https://unknown.example/x", hints).lang, "de");
  assert.equal(legacyVocabOrigin("not a url", hints).lang, "de");
});

test("store functions read from the database", async () => {
  const lib = writeFixture();
  const db = await openDb(dbFile());
  await importJsonLibrary(db, lib, { fallbackLang: "fr", now: NOW });
  store.attachLibrary(createLibrary(db));

  // Same list, same order as the JSON store gave: newest first, video hidden.
  const today = (JSON.parse(fs.readFileSync(path.join(lib, "index.json"), "utf8")) as ArticleSummary[])
    .filter((a) => a.kind !== "video")
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  assert.deepEqual(await store.listArticles(), today);
  assert.deepEqual(await store.getArticle(frArticle.id), frArticle);
  store.attachLibrary(null);
  await db.destroy();
});

test("store writes go to the database only", async () => {
  const db = await openDb(dbFile());
  store.attachLibrary(createLibrary(db));
  const filesBefore = fs.existsSync(path.join(userData, "library")) ? snapshot(path.join(userData, "library")) : new Map();

  const a: Article = { ...arArticle, id: articleIdFor("https://www.aljazeera.net/new"), url: "https://www.aljazeera.net/new", translationsTo: undefined, savedAt: "2026-05-01T00:00:00.000Z" };
  delete (a as Partial<Article>).translationsTo;
  await store.saveArticle(a);
  await store.saveArticle({ ...videoArticle, id: "old-video" });
  assert.deepEqual((await store.listArticles()).map((x) => x.id), [a.id]);
  assert.equal(await store.getArticle("old-video"), null);

  await store.updateArticle(a.id, { progress: 70, translationsTo: { en: { "قرأتُ الكِتَابَ.": "I read the book." } } });
  await store.updateArticle(a.id, { translationsTo: { en: { "عنوان": "Title" }, fr: { "عنوان": "Titre" } } });
  const updated = await store.getArticle(a.id);
  assert.equal(updated?.progress, 70);
  assert.deepEqual(updated?.translationsTo, { en: { "قرأتُ الكِتَابَ.": "I read the book.", "عنوان": "Title" }, fr: { "عنوان": "Titre" } });

  await store.deleteArticle(a.id);
  assert.deepEqual(await store.listArticles(), []);
  assert.equal((await rowCounts(db)).translations, 0);

  // Nothing was written to the JSON library.
  const filesAfter = fs.existsSync(path.join(userData, "library")) ? snapshot(path.join(userData, "library")) : new Map();
  assert.deepEqual([...filesAfter.keys()].filter((k) => /articles|index|vocab/.test(k)), [...filesBefore.keys()].filter((k) => /articles|index|vocab/.test(k)));
  store.attachLibrary(null);
  await db.destroy();
});

test("library functions refuse to run before the database is ready", async () => {
  store.attachLibrary(null);
  await assert.rejects(store.listArticles(), /library/i);
});

test("startup: a failed upgrade reports the error, and Try again reruns it", async () => {
  const lib = writeFixture();
  const file = dbFile();
  let attempts = 0;
  const attached: unknown[] = [];
  const startup = new LibraryStartup({
    dbFile: file,
    libraryDir: lib,
    open: openDb,
    importLibrary: async (db, dir, opts) => {
      attempts++;
      if (attempts === 1) throw new Error("disk full");
      return importJsonLibrary(db, dir, opts);
    },
    attach: (library) => attached.push(library),
  });
  startup.open();
  assert.equal(startup.current(), null, "nothing before the upgrade has run");
  const ready = startup.ready();
  assert.deepEqual(await startup.state("fr"), { library: "upgrade-failed", message: "disk full" });
  assert.equal(startup.current(), null, "nothing while the upgrade has failed");
  assert.equal(await ready, false);
  assert.deepEqual(attached, []);
  // A second state call doesn't rerun the upgrade; only Try again does.
  assert.deepEqual(await startup.state("fr"), { library: "upgrade-failed", message: "disk full" });
  assert.equal(attempts, 1);
  assert.deepEqual(await startup.retry(), { library: "ready" });
  assert.equal(await startup.ready(), true);
  assert.ok(startup.current(), "the database at once, without waiting, once ready");
  assert.equal(attached.length, 1);
  assert.equal(attempts, 2);
  await startup.close();
  assert.equal(startup.current(), null);
});

test("startup prepares the database once, before it is handed out", async () => {
  const lib = writeFixture();
  const order: string[] = [];
  const startup = new LibraryStartup({
    dbFile: dbFile(),
    libraryDir: lib,
    open: openDb,
    importLibrary: importJsonLibrary,
    attach: () => order.push("attach"),
    prepare: async (db) => {
      assert.equal(startup.current(), null, "no one has the database yet");
      order.push(`prepare ${typeof db.selectFrom}`);
    },
  });
  assert.deepEqual(await startup.state("fr"), { library: "ready" });
  assert.deepEqual(order, ["prepare function", "attach"]);
  await startup.close();
});

test("quitting waits for a transaction in progress, which then commits", async () => {
  const file = dbFile();
  const startup = new LibraryStartup({ dbFile: file, libraryDir: writeFixture(), open: openDb, importLibrary: importJsonLibrary, attach: () => undefined });
  assert.deepEqual(await startup.state("fr"), { library: "ready" });
  const db = (await startup.database())!;
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  // A review or an add half-way through when the app quits: its second write comes after close() is called.
  const tx = withTx(db, async (trx) => {
    await trx.insertInto("meta").values({ key: "probe", value: "1" }).execute();
    entered();
    await new Promise((r) => setTimeout(r, 50));
    await trx.updateTable("meta").set({ value: "2" }).where("key", "=", "probe").execute();
  });
  await inside;
  await Promise.all([startup.close(), tx]);
  const after = await openDb(file);
  assert.equal((await after.selectFrom("meta").select("value").where("key", "=", "probe").executeTakeFirst())?.value, "2");
  await after.destroy();
});

test("index-only articles stay listed, and repeated saved-word ids still each become an example", async () => {
  const lib = writeFixture();
  const orphan = { ...summarize(frArticle), id: "gone", url: "https://www.lemonde.fr/gone.html", savedAt: "2026-04-01T00:00:00.000Z" };
  const index = JSON.parse(fs.readFileSync(path.join(lib, "index.json"), "utf8"));
  fs.writeFileSync(path.join(lib, "index.json"), JSON.stringify([...index, orphan]));
  fs.writeFileSync(path.join(lib, "vocab.json"), JSON.stringify([vocab[0], { ...(vocab[0] as object), sentence: "Il met le couvert." }, { ...(vocab[0] as object), lemma: "  " }]));
  const db = await openDb(dbFile());
  assert.deepEqual(await importJsonLibrary(db, lib, { fallbackLang: "fr", now: NOW }), { articles: 4, examples: 3, skipped: 1 });
  const library = createLibrary(db);
  assert.deepEqual((await library.listArticles()).map((a) => a.id), ["gone", arArticle.id, frArticle.id]);
  assert.equal(await library.getArticle("gone"), null); // as before: listed, but its file is missing
  const entries = await examplesAsShown(db, ["fr"]);
  assert.equal(entries.length, 3);
  assert.ok(entries.some((e) => e.id === "v1"));
  assert.equal(new Set(entries.map((e) => e.id)).size, 3);
  // Each reads back from its own card too, as the review screen asks for it.
  for (const e of entries) assert.ok((await cardExamples(db, e.cardId)).some((x) => x.id === e.id));
  // A blank lemma falls back to the word.
  assert.deepEqual((await db.selectFrom("cards").select("form_key").orderBy("form_key").execute()).map((c) => c.form_key), ["met", "mettre"]);
  await db.destroy();
});

test("an imported article with no date and no sentences is listed last and opens empty", async () => {
  const lib = writeFixture();
  const bare = { id: "bare", url: "https://www.lemonde.fr/bare.html", title: "Sans date", language: "fr", source: "Le Monde" };
  fs.writeFileSync(path.join(lib, "articles", "bare.json"), JSON.stringify(bare));
  const index = JSON.parse(fs.readFileSync(path.join(lib, "index.json"), "utf8"));
  fs.writeFileSync(path.join(lib, "index.json"), JSON.stringify([...index, bare]));
  const db = await openDb(dbFile());
  await importJsonLibrary(db, lib, { fallbackLang: "fr", now: NOW });
  const library = createLibrary(db);
  assert.deepEqual((await library.listArticles()).map((a) => a.id), [arArticle.id, frArticle.id, "bare"]);
  const opened = await library.getArticle("bare");
  assert.deepEqual(opened?.blocks, []); // what the extract handler checks before using a cached copy
  assert.equal(opened?.title, "Sans date");
  await db.destroy();
});

test("a second batch of translations only adds its own rows", async () => {
  const db = await openDb(dbFile());
  const library = createLibrary(db);
  const a: Article = { ...frArticle };
  delete (a as Partial<Article>).translationsTo;
  await library.saveArticle(a);
  await library.putTranslations(a.id, "en", { "Il met la table.": "He sets the table." });
  await sql`create table log (what text)`.execute(db);
  for (const ev of ["insert", "update", "delete"])
    await sql.raw(`create trigger log_${ev} after ${ev} on translations begin insert into log values ('${ev}'); end`).execute(db);
  await sql`create trigger log_article after update on articles begin insert into log values ('article'); end`.execute(db);
  await library.putTranslations(a.id, "en", { "Le chat dort.": "The cat sleeps." });
  const log = await sql<{ what: string }>`select what from log`.execute(db);
  assert.deepEqual(log.rows.map((r) => r.what), ["insert"]);
  // A changed translation updates its row; a new target and stray text are recorded on the article.
  await library.putTranslations(a.id, "en", { "Le chat dort.": "The cat is asleep." });
  await library.putTranslations(a.id, "de", { "Il met la table.": "Er deckt den Tisch.", "Weg.": "Gone." });
  assert.deepEqual((await library.getArticle(a.id))?.translationsTo, {
    en: { "Il met la table.": "He sets the table.", "Le chat dort.": "The cat is asleep." },
    de: { "Il met la table.": "Er deckt den Tisch.", "Weg.": "Gone." },
  });
  await db.destroy();
});

test("reading an article again keeps its progress, translations, flags and first save date", async () => {
  const db = await openDb(dbFile());
  const library = createLibrary(db);
  await library.saveArticle(frArticle);
  // Read again, as extract.ts reads it: fresh text, nothing of the reader's yet.
  const fresh: Article = {
    ...frArticle,
    blocks: [...frArticle.blocks, { type: "p", sentences: ["Une phrase nouvelle."] }],
    translations: {},
    progress: 0,
    savedAt: "2026-06-01T00:00:00.000Z",
  };
  delete (fresh as Partial<Article>).translationsTo;
  delete (fresh as Partial<Article>).favorite;
  const kept = { ...frArticle, blocks: fresh.blocks };
  assert.deepEqual(await library.saveArticle(fresh), kept);
  assert.deepEqual(await library.getArticle(frArticle.id), kept);
  assert.deepEqual((await library.listArticles()).map((a) => [a.id, a.progress, a.savedAt]), [[frArticle.id, 40, frArticle.savedAt]]);
  await db.destroy();
});

test("an address that redirected opens its saved article next time", async () => {
  const db = await openDb(dbFile());
  const library = createLibrary(db);
  const asked = articleIdFor("https://lemonde.fr/s/abc");
  await library.saveArticle(frArticle, { requestedId: asked });
  assert.deepEqual(await library.getArticle(asked), frArticle);
  await library.removeArticle(frArticle.id);
  assert.equal(await library.getArticle(asked), null);
  assert.equal((await sql<{ n: number }>`select count(*) as n from article_aliases`.execute(db)).rows[0].n, 0);
  await db.destroy();
});

test("startup doesn't wait forever when the window never asks", async () => {
  let attempts = 0;
  const startup = new LibraryStartup({
    dbFile: dbFile(),
    libraryDir: writeFixture(),
    open: openDb,
    importLibrary: async (db, dir, opts) => (attempts++, importJsonLibrary(db, dir, opts)),
    attach: () => undefined,
  });
  startup.open();
  startup.startAfter(10);
  assert.equal(await startup.ready(), true);
  assert.deepEqual(await startup.state("fr"), { library: "ready" }); // asking late doesn't rerun it
  assert.equal(attempts, 1);
  // Asked in time, the timer does nothing.
  const asked = new LibraryStartup({ dbFile: dbFile(), libraryDir: writeFixture(), open: openDb, importLibrary: async (db, dir, opts) => (attempts++, importJsonLibrary(db, dir, opts)), attach: () => undefined });
  asked.startAfter(10);
  await asked.state("fr");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(attempts, 2);
  await startup.close();
  await asked.close();
});

test("migration 0002 moves cards whose script contradicts their language, merging into an existing twin", async () => {
  const raw = new DatabaseSync(dbFile());
  raw.exec("pragma foreign_keys = on;");
  const db = new Kysely<DB>({ dialect: nodeSqliteDialect(raw) });
  const migrator = new Migrator({ db, provider: migrationProvider });
  assert.equal((await migrator.migrateTo("0001-initial")).error, undefined);
  const card = (id: string, lang: string, form: string, translation = "") => ({
    id, lang, form, form_key: normKey(form), translation, definition: null, created_at: 1, suspended: 0, fsrs_json: "{}", due: 1, is_new: 1,
  });
  await db.insertInto("cards").values([
    card("lone", "fr", "لخبراء", "experts"), // no ar twin: just moves
    card("dup", "fr", "كتاب"), // an ar twin exists: merges into it
    card("twin", "ar", "كتاب", "book"),
    card("ok", "fr", "chat", "cat"),
    card("fa", "fa", "کتاب", "book"), // Persian in Arabic script: the script agrees, it stays
  ]).execute();
  const ex = (id: string, card_id: string) => ({ id, card_id, sentence: "s", sentence_translation: null, source_kind: "article" as const, source_id: null, source_title: null, source_url: null, at: 1, span_start: null, span_end: null, live_sentence_id: null, clip: null });
  await db.insertInto("card_examples").values([ex("e1", "lone"), ex("e2", "dup"), ex("e3", "twin")]).execute();
  await db.insertInto("reviews").values({ id: "r1", card_id: "dup", rating: 3, reviewed_at: 1, log_json: "{}" }).execute();

  assert.equal((await migrator.migrateToLatest()).error, undefined);
  const cards = await db.selectFrom("cards").select(["id", "lang"]).orderBy("id").execute();
  assert.deepEqual(cards.map((c) => [c.id, c.lang]), [["fa", "fa"], ["lone", "ar"], ["ok", "fr"], ["twin", "ar"]]);
  const examples = await db.selectFrom("card_examples").select(["id", "card_id"]).orderBy("id").execute();
  assert.deepEqual(examples.map((e) => [e.id, e.card_id]), [["e1", "lone"], ["e2", "twin"], ["e3", "twin"]]);
  assert.equal((await db.selectFrom("reviews").select("card_id").executeTakeFirstOrThrow()).card_id, "twin");
  await db.destroy();
});
