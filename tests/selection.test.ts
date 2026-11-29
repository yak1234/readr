import test from "node:test";
import assert from "node:assert/strict";
import { cardPhrase, clampEnds, contextFromRange, translationFromParts, type SentencePoint } from "../src/lib/selection";

const SENTENCE = "Le ministre a été mis en cause, puis relâché.";
const sentence = (text = SENTENCE, key = "2:0", final = true) => ({ key, text, final });
/** The points around the first `selected` in `text`, inside one sentence element. */
function around(selected: string, s = sentence()): [SentencePoint, SentencePoint] {
  const at = s.text.indexOf(selected);
  assert.ok(at >= 0, `"${selected}" is in the sentence`);
  return [
    { sentence: s, offset: at },
    { sentence: s, offset: at + selected.length },
  ];
}

test("selectionContext rejects multi-sentence and letterless selections", () => {
  const a = sentence("Il pleut.", "0:0");
  const b = sentence("Il neige.", "0:1");
  assert.equal(contextFromRange({ sentence: a, offset: 3 }, { sentence: b, offset: 4 }), null, "two sentences");
  assert.equal(contextFromRange({ sentence: a, offset: 3 }, { sentence: null, offset: 0 }), null, "leaves the sentence");
  assert.equal(contextFromRange({ sentence: null, offset: 0 }, { sentence: null, offset: 4 }), null, "outside any sentence");

  const dated = sentence("En 2026, rien… vraiment.");
  assert.equal(contextFromRange(...around("2026", dated)), null, "digits only");
  assert.equal(contextFromRange(...around("…", dated)), null, "an ellipsis");
  assert.equal(contextFromRange(...around(" ", dated)), null, "whitespace");

  const preview = sentence("on entend encore la suite", "preview", false);
  assert.equal(contextFromRange(...around("encore", preview)), null, "a live sentence still being heard");

  const [start] = around("cause");
  assert.equal(contextFromRange(start, start), null, "nothing selected");
});

test("selection inside one sentence gives offsets", () => {
  const ctx = contextFromRange(...around("mis en cause"));
  assert.deepEqual(ctx, { sentenceKey: "2:0", sentence: SENTENCE, start: 18, end: 30, text: "mis en cause" });
  assert.equal(SENTENCE.slice(ctx!.start, ctx!.end), "mis en cause");
});

test("a backwards selection is put in order", () => {
  const [start, end] = around("cause");
  assert.deepEqual(contextFromRange(end, start), contextFromRange(start, end));
});

test("whitespace and punctuation at either edge are trimmed, so a word with its comma still snaps", () => {
  const ctx = contextFromRange(...around(" cause, "));
  assert.equal(ctx?.text, "cause");
  assert.equal(SENTENCE.slice(ctx!.start, ctx!.end), "cause");

  const quoted = sentence("« Chaque numéro est un témoignage », dit-elle.");
  assert.equal(contextFromRange(...around("« Chaque", quoted))?.text, "Chaque");
  assert.equal(contextFromRange(...around("dit-elle.", quoted))?.text, "dit-elle", "inner hyphen kept");
  assert.equal(contextFromRange(...around("l'époque", sentence("De l'époque.")))?.text, "l'époque", "inner apostrophe kept");
});

test("offsets are UTF-16, as the DOM counts them, after an emoji", () => {
  const s = sentence("😀 Il a mis en cause le ministre");
  const ctx = contextFromRange(...around("cause", s));
  assert.equal(ctx?.start, s.text.indexOf("cause"));
  assert.equal(s.text.slice(ctx!.start, ctx!.end), "cause");
});

test("Arabic letters count as letters", () => {
  const s = sentence("زار الوزير وبيت المدير.");
  assert.equal(contextFromRange(...around("وبيت", s))?.text, "وبيت");
});

test("an end in the whitespace after (or before) the other end's sentence is clamped to that sentence", () => {
  const a = sentence("Il pleut.", "0:0");
  const b = sentence("Il neige.", "0:1");
  // from "pleut" to the space between the sentences, or to the very start of the next one
  const start: SentencePoint = { sentence: a, offset: 3 };
  for (const end of [{ sentence: null, offset: 0 }, { sentence: b, offset: 0 }] as SentencePoint[]) {
    const [s2, e2] = clampEnds(start, end, { afterStart: " ", beforeEnd: "Il pleut. " });
    assert.deepEqual(contextFromRange(s2, e2)?.text, "pleut");
  }
  // from the space before a sentence into it
  const [s3, e3] = clampEnds({ sentence: null, offset: 0 }, { sentence: b, offset: 5 }, { afterStart: "Il ne", beforeEnd: "  " });
  assert.equal(contextFromRange(s3, e3)?.text, "Il ne");
  // real text outside the sentence is never clamped away
  const [s4, e4] = clampEnds(start, { sentence: b, offset: 2 }, { afterStart: " Il", beforeEnd: "pleut. " });
  assert.equal(contextFromRange(s4, e4), null);
});

test("Translate takes any selection with letters: the selected parts of the sentences it touches, those sentences as context", () => {
  // Only sentence text counts: a translation line drawn between the two sentences is not part of it.
  assert.deepEqual(translationFromParts([" simplifiée.", "M. Benali, "], ["À Alger, c'est simplifiée.", "M. Benali, conservateur."]), {
    text: "simplifiée. M. Benali",
    context: "À Alger, c'est simplifiée. M. Benali, conservateur.",
  });
  assert.equal(translationFromParts(["2026 — …"], ["En 2026 — …"]), null);
  assert.equal(translationFromParts(["   "], ["Il pleut."]), null);
  assert.equal(translationFromParts([], []), null, "outside any sentence");
});

test("the right-click items: none without text, both off without letters, Add off only for a selection known to cross sentences", async () => {
  const { selectionItems } = await import("../electron/selection-menu");
  const ran: string[] = [];
  const run = (a: string) => ran.push(a);
  const enabled = (items: { label?: string; enabled?: boolean }[]) => items.filter((i) => i.label).map((i) => [i.label, i.enabled]);
  assert.deepEqual(selectionItems("   ", null, run), [], "no text, no items");
  assert.deepEqual(enabled(selectionItems("2026", null, run)), [["Translate", false], ["Add to flashcards", false]]);
  // Not reported yet, or reported for another selection (the right-click selected a word just now): both on.
  assert.deepEqual(enabled(selectionItems("cause", null, run)), [["Translate", true], ["Add to flashcards", true]]);
  assert.deepEqual(enabled(selectionItems("cause", { text: "autre", add: false }, run)), [["Translate", true], ["Add to flashcards", true]]);
  // Reported for this very selection: it crosses sentences, so Translate only.
  assert.deepEqual(enabled(selectionItems("simplifiée.\nM. Benali", { text: "simplifiée. M. Benali", add: false }, run)), [["Translate", true], ["Add to flashcards", false]]);
  for (const item of selectionItems("cause", null, run)) item.click?.({} as never, undefined, {} as never);
  assert.deepEqual(ran, ["translate", "add-card"]);
});

test("the Add note says what happened to the card's translation", async () => {
  const { addedNote } = await import("../src/lib/selection-actions");
  assert.equal(addedNote("new", "pending", true), "Added to your cards");
  assert.equal(addedNote("appended", { ok: true, text: "x" }, false), "Added this sentence to an existing card");
  assert.equal(addedNote("new", { ok: false, reason: "unavailable" }, true), "Added to your cards");
  assert.equal(addedNote("new", { ok: false, reason: "unavailable" }, false), "Added. No translation for this language.");
  assert.equal(addedNote("new", { ok: false, reason: "offline" }, true), "Added. The translation will be missing until the translator is running.");
  assert.equal(addedNote("new", { ok: false, reason: "empty" }, false), "Added. No translation came back.");
});

test("cardPhrase keys a card on the dictionary's answer, and on nothing while there is no dictionary or analysis", () => {
  const sentence = "Il a été mis en cause.";
  const at = sentence.indexOf("mis en cause");
  const snap = { start: at, end: at + 12, form: "mettre en cause", definition: "to call into question", snapped: true, ready: true };
  assert.deepEqual(cardPhrase(snap, sentence), { span: [at, at + 12], text: "mis en cause", form: "mettre en cause", definition: "to call into question" });
  assert.equal(cardPhrase({ ...snap, form: "" }, sentence)?.form, "mis en cause"); // no form: the text itself
  // First run, models still downloading: the server's form is only the text as selected. No card.
  assert.equal(cardPhrase({ start: at, end: at + 3, form: "mis", definition: "", snapped: false, ready: false }, sentence), null);
  assert.equal(cardPhrase(null, sentence), null); // the sidecar didn't answer
});
