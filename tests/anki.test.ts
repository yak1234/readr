import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportCards } from "../electron/anki";
import type { CardExample, CardWithExamples } from "../shared/cards";

const example = (over: Partial<CardExample>): CardExample => ({
  id: "ex-1",
  sentence: "Le pouvoir d'achat baisse.",
  sentenceTranslation: "Purchasing power is falling.",
  span: [13, 18],
  sourceKind: "article",
  sourceId: null,
  sourceTitle: "Les prix",
  sourceName: "Le Monde",
  sourceUrl: "https://www.lemonde.fr/x.html",
  at: Date.UTC(2026, 10, 3, 9),
  clip: null,
  hasClip: Boolean(over.clip),
  liveSessionId: null,
  liveSentenceId: null,
  ...over,
});

const card = (over: Partial<CardWithExamples>): CardWithExamples => ({
  id: "c-1",
  lang: "fr",
  form: "achat",
  translation: "purchase",
  definition: null,
  createdAt: 0,
  suspended: false,
  isNew: true,
  due: 0,
  examples: [example({})],
  ...over,
});

const outDir = () => mkdtempSync(join(tmpdir(), "readr-anki-"));
/** The note rows (Anki's `#` header lines left out), split into columns. */
const rows = (file: string) => readFileSync(file, "utf8").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t"));

test("export writes tsv and media", async () => {
  const dir = outDir();
  const clip = new Uint8Array([79, 103, 103, 83, 0, 2]);
  const cards = [
    card({}),
    card({
      id: "c-2",
      form: "reporter",
      translation: "to postpone",
      definition: "remettre à plus tard",
      examples: [
        example({ id: "ex-radio", sentence: "Le gouvernement envisage de reporter la réforme.", sentenceTranslation: "The government may postpone the reform.", span: [28, 36], sourceKind: "radio", sourceTitle: "France Culture", sourceName: "France Culture", sourceUrl: "http://radio.example/fc.mp3", clip }),
      ],
    }),
  ];
  const result = await exportCards(cards, dir);
  assert.deepEqual(result, { file: join(dir, "readr-cards.txt"), media: 1 });

  const text = readFileSync(result.file, "utf8");
  assert.ok(text.startsWith("#separator:tab\n#html:true\n#columns:Front\tBack\tAudio\tSource\tTags\n#tags column:5\n"));
  assert.equal(rows(result.file).length, 2);
  const [plain, radio] = rows(result.file);
  assert.equal(plain.length, 5);
  assert.equal(radio.length, 5);

  assert.equal(plain[0], "<b>achat</b><br><i>Le pouvoir d'<b>achat</b> baisse.</i>");
  assert.equal(plain[1], "purchase<br><i>Purchasing power is falling.</i>");
  assert.equal(plain[2], "", "no clip, no sound tag");
  assert.equal(plain[3], "Le Monde");
  assert.equal(plain[4], "readr readr::fr");

  assert.equal(radio[0], "<b>reporter</b><br><i>Le gouvernement envisage de <b>reporter</b> la réforme.</i>");
  assert.equal(radio[1], "to postpone<br>remettre à plus tard<br><i>The government may postpone the reform.</i>");
  assert.equal(radio[2], "[sound:readr-ex-radio.ogg]");
  assert.equal(radio[3], "France Culture");

  assert.deepEqual(readdirSync(join(dir, "media")), ["readr-ex-radio.ogg"]);
  assert.deepEqual([...readFileSync(join(dir, "media", "readr-ex-radio.ogg"))], [...clip]);
});

test("export escapes tabs and newlines", async () => {
  const dir = outDir();
  const { file, media } = await exportCards(
    [
      card({
        form: "a\tb",
        translation: "line one\nline two\r\nthree",
        definition: 'x < y & "z"',
        examples: [example({ sentence: "Tab\there and\nthere.", span: null, sentenceTranslation: null, sourceName: "Site\twith tab" })],
      }),
    ],
    dir,
  );
  assert.equal(media, 0);
  const lines = readFileSync(file, "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
  assert.equal(lines.length, 1, "one note, one line");
  const cols = lines[0].split("\t");
  assert.equal(cols.length, 5, "only the four separators");
  assert.equal(cols[0], "<b>a b</b><br><i>Tab here and there.</i>");
  assert.equal(cols[1], "line one line two three<br>x &lt; y &amp; &quot;z&quot;");
  assert.equal(cols[3], "Site with tab");
});

test("export of a card with no examples, and the example with audio is the one shown", async () => {
  const dir = outDir();
  const clip = new Uint8Array([1, 2, 3]);
  const { file, media } = await exportCards(
    [
      card({ id: "bare", form: "seul", translation: "alone", examples: [] }),
      card({
        id: "two",
        form: "chat",
        translation: "cat",
        examples: [
          example({ id: "newest", sentence: "Un chat noir.", span: [3, 7], sentenceTranslation: null }),
          example({ id: "heard", sentence: "Le chat dort.", span: [3, 7], sentenceTranslation: "The cat sleeps.", sourceKind: "tv", sourceName: "France 24", clip }),
        ],
      }),
    ],
    dir,
  );
  assert.equal(media, 1);
  const [bare, two] = rows(file);
  assert.deepEqual(bare, ["<b>seul</b>", "alone", "", "", "readr readr::fr"]);
  assert.equal(two[0], "<b>chat</b><br><i>Le <b>chat</b> dort.</i>");
  assert.equal(two[2], "[sound:readr-heard.ogg]");
  assert.equal(two[3], "France 24");
});

test("export loads each shown example's clip through the loader, and only those", async () => {
  const dir = outDir();
  const asked: string[] = [];
  const cards = Array.from({ length: 40 }, (_, i) =>
    card({ id: `c${i}`, form: `mot${i}`, examples: [example({ id: `old${i}`, hasClip: true }), example({ id: `heard${i}`, hasClip: i % 2 === 0 })].reverse() }),
  );
  const { media } = await exportCards(cards, dir, async (e) => {
    asked.push(e.id);
    return new Uint8Array([e.id.length]);
  });
  assert.equal(media, 40);
  assert.equal(asked.length, 40, "one clip per card: the shown example's");
  assert.ok(asked.includes("heard0") && asked.includes("old1") && !asked.includes("old0"));
  assert.equal(readdirSync(join(dir, "media")).length, 40);
});
