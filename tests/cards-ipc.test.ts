import { test } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import { newCardFrom } from "../shared/cards";

// cards-ipc.ts registers handlers on Electron's ipcMain; only its checks are tested here.
const load = (Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown })._load;
(Module as unknown as { _load: typeof load })._load = function (request, ...rest) {
  if (request === "electron") return { ipcMain: { handle: () => undefined } };
  return load.call(this, request, ...rest);
};
const { MAX_TEXT, newCard } = require("../electron/cards-ipc") as typeof import("../electron/cards-ipc");

const source = { sourceKind: "radio" as const, sourceId: "fip", sourceTitle: "FIP", sourceUrl: "https://radio.example/fip.mp3" };

test("cards:add keeps at most MAX_TEXT characters of a translation or definition", () => {
  const long = "x".repeat(MAX_TEXT + 50);
  const card = newCard({ lang: "fr", form: "chat", translation: long, definition: long, example: { sentence: "Le chat.", ...source } });
  assert.equal(card?.translation.length, MAX_TEXT);
  assert.equal(card?.definition?.length, MAX_TEXT);
  assert.equal(MAX_TEXT, 2000);
});

test("cards:add takes a live sentence id only when it is a UUID from a radio or TV example", () => {
  const id = "0b7e3c1a-5d2f-4c8e-9a6b-1f2e3d4c5b6a";
  const ex = (over: object) => ({ lang: "fr", form: "chat", translation: "", definition: null, example: { sentence: "Le chat.", ...source, ...over } });
  assert.equal(newCard(ex({ liveSentenceId: id }))?.example.liveSentenceId, id);
  assert.equal(newCard(ex({ liveSentenceId: "../../etc" }))?.example.liveSentenceId, undefined);
  assert.equal(newCard(ex({ liveSentenceId: id, sourceKind: "article" }))?.example.liveSentenceId, undefined);
});

test("newCardFrom builds the card every window adds, and cards:add accepts it unchanged", () => {
  const card = newCardFrom({ lang: "fr", form: "chat", sentence: "Le chat dort.", sentenceTranslation: "", source, span: [3, 7], liveSentenceId: null });
  assert.deepEqual(card, {
    lang: "fr",
    form: "chat",
    translation: "",
    definition: null,
    example: { sentence: "Le chat dort.", sentenceTranslation: null, ...source, span: [3, 7] },
  });
  assert.deepEqual(newCard(card), card);
  const live = newCardFrom({ lang: "fr", form: "chat", translation: "cat", definition: "un félin", sentence: "Le chat dort.", sentenceTranslation: "The cat sleeps.", source, span: null, liveSentenceId: "0b7e3c1a-5d2f-4c8e-9a6b-1f2e3d4c5b6a" });
  assert.equal(live.translation, "cat");
  assert.equal(live.definition, "un félin");
  assert.equal(live.example.sentenceTranslation, "The cat sleeps.");
  assert.equal(live.example.liveSentenceId, "0b7e3c1a-5d2f-4c8e-9a6b-1f2e3d4c5b6a");
});
