import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultLang, languagesWithContent } from "../shared/language-switch";

const feed = (lang: string) => ({ lang });
const station = (lang: string) => ({ lang });
const item = (language: string, kind?: string) => ({ language, kind });

test("languagesWithContent lists each language once, French before Arabic before English, the rest by name", () => {
  assert.deepEqual(languagesWithContent([feed("ar"), feed("fr"), feed("ar")], [station("ar")], []), ["fr", "ar"]);
  assert.deepEqual(languagesWithContent([feed("en")], [station("de"), station("ar")], [item("fr")]), ["fr", "ar", "en", "de"]);
  assert.deepEqual(languagesWithContent([], [station("es"), station("de")], []), ["de", "es"]);
});

test("languagesWithContent counts stations, library articles and sources with every section unticked, but not saved radio transcripts", () => {
  assert.deepEqual(languagesWithContent([], [station("ar")], []), ["ar"]);
  assert.deepEqual(languagesWithContent([], [], [item("it")]), ["it"]);
  assert.deepEqual(languagesWithContent([], [], [item("ar", "radio")]), []);
  assert.deepEqual(languagesWithContent([], [], [], [{ lang: "pt" }]), ["pt"]);
  assert.deepEqual(languagesWithContent([], [], []), []);
});

test("defaultLang keeps the saved language while it has content, else the first available, else French", () => {
  assert.equal(defaultLang({ currentLang: "ar" }, ["fr", "ar"]), "ar");
  assert.equal(defaultLang({ currentLang: "ar" }, ["fr"]), "fr");
  assert.equal(defaultLang({ currentLang: "" }, ["ar", "en"]), "ar");
  assert.equal(defaultLang({ currentLang: "ar" }, []), "fr");
  assert.equal(defaultLang({ currentLang: "" }, []), "fr");
});
