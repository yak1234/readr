import assert from "node:assert/strict";
import { test } from "node:test";
import { TRANSLATABLE, languageForText, languageInfo, normaliseLanguageTags } from "../shared/languages";

test("Radio Browser language tags become ISO codes, in order, without duplicates", () => {
  assert.deepEqual(normaliseLanguageTags("arabic,french"), ["ar", "fr"]);
  assert.deepEqual(normaliseLanguageTags("ar,Arabic"), ["ar"]);
  assert.deepEqual(normaliseLanguageTags("Français"), ["fr"]);
  assert.deepEqual(normaliseLanguageTags("العربية"), ["ar"]);
  assert.deepEqual(normaliseLanguageTags(""), []);
  assert.deepEqual(normaliseLanguageTags("klingon"), []);
  assert.deepEqual(normaliseLanguageTags("mandarin, farsi,flemish"), ["zh", "fa", "nl"]);
});

test("language facts drive the UI", () => {
  assert.equal(languageInfo("ar").dir, "rtl");
  assert.equal(languageInfo("ar").translate, true);
  assert.equal(languageInfo("sw").translate, false);
  assert.equal(languageInfo("fr").speak, true);
  assert.equal(languageInfo("fr").asr, "fr-FR");
  assert.equal(TRANSLATABLE.length, 33);
});

test("unknown codes fall back to the code itself", () => {
  assert.deepEqual(languageInfo("xx"), { code: "xx", name: "xx", native: "xx", translate: false, speak: false, asr: "auto", dir: "ltr", script: "Latn" });
});

test("each language says which way it runs and its usual script", () => {
  assert.equal(languageInfo("ar").dir, "rtl");
  assert.equal(languageInfo("ar").script, "Arab");
  assert.equal(languageInfo("ur").script, "Arab");
  assert.equal(languageInfo("he").script, "Hebr");
  assert.equal(languageInfo("fr").dir, "ltr");
  assert.equal(languageInfo("fr").script, "Latn");
  assert.equal(languageInfo("zh-Hant").script, "Hant");
  assert.equal(languageInfo("ar").standardVariety, "Modern Standard Arabic");
  assert.equal(languageInfo("fr").standardVariety, undefined);
});

test("prototype keys are not languages", () => {
  assert.equal(languageInfo("constructor").name, "constructor");
});

import { LANGUAGES } from "../shared/languages";

test("every Nemotron 3.5 language has its locale and quality tier", () => {
  const ready = { en: "en-US", es: "es-ES", fr: "fr-FR", it: "it-IT", pt: "pt-BR", nl: "nl-NL", de: "de-DE", tr: "tr-TR", ru: "ru-RU", ar: "ar-AE", hi: "hi-IN", ja: "ja-JP", ko: "ko-KR", vi: "vi-VN", uk: "uk-UA" };
  const broad = { pl: "pl-PL", sv: "sv-SE", cs: "cs-CZ", no: "nb-NO", da: "da-DK", bg: "bg-BG", fi: "fi-FI", hr: "hr-HR", sk: "sk-SK", zh: "zh-CN", hu: "hu-HU", ro: "ro-RO", et: "et-EE" };
  const adapt = { el: "el-GR", lt: "lt-LT", lv: "lv-LV", mt: "mt-MT", sl: "sl-SI", he: "he-IL", th: "th-TH", nn: "nn-NO" };
  for (const [tier, group] of [["ready", ready], ["broad", broad], ["adaptation", adapt]] as const) {
    for (const [code, locale] of Object.entries(group)) {
      assert.equal(languageInfo(code).asr, locale, code);
      assert.equal(languageInfo(code).asrTier, tier, code);
    }
  }
  assert.equal(languageInfo("sw").asr, "auto");
  assert.equal(languageInfo("sw").asrTier, undefined);
  assert.equal(languageInfo("mt").translate, false);
  assert.equal(normaliseLanguageTags("maltese")[0], "mt");
  assert.equal(TRANSLATABLE.length, 33);
});

test("a word's script names its language where only one language is meant", () => {
  // "fr" can't be written in these scripts, so the script's own language comes back; Latin and no script leave "fr".
  assert.equal(languageForText("لخبراء", "fr"), "ar");
  assert.equal(languageForText("книга", "fr"), "ru");
  assert.equal(languageForText("书", "fr"), "zh");
  assert.equal(languageForText("책", "fr"), "ko");
  assert.equal(languageForText("ספר", "fr"), "he");
  assert.equal(languageForText("βιβλίο", "fr"), "el");
  assert.equal(languageForText("किताब", "fr"), "hi");
  assert.equal(languageForText("หนังสือ", "fr"), "th");
  assert.equal(languageForText("ほん", "fr"), "ja");
  assert.equal(languageForText("本を読む", "fr"), "ja"); // kana with Han is Japanese
  assert.equal(languageForText("livre", "fr"), "fr"); // Latin: many languages
  assert.equal(languageForText("123 !", "fr"), "fr");
  assert.equal(languageForText("COVID كورونا", "fr"), "ar"); // the main script decides
});

test("the script corrects a language it contradicts, and leaves a consistent one alone", () => {
  assert.equal(languageForText("لخبراء", "fr"), "ar");
  assert.equal(languageForText("کتاب", "fa"), "fa"); // Persian is written in Arabic script
  assert.equal(languageForText("книга", "uk"), "uk");
  assert.equal(languageForText("книга", "en"), "ru");
  assert.equal(languageForText("書", "zh-Hant"), "zh-Hant");
  assert.equal(languageForText("書", "ja"), "ja");
  assert.equal(languageForText("livre", "fr"), "fr");
  assert.equal(languageForText("livre", ""), "");
  assert.equal(languageForText("لخبراء", ""), "ar");
});
