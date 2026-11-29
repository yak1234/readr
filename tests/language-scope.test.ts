import { test } from "node:test";
import assert from "node:assert/strict";
import { languageScope } from "../src/lib/language-scope";
import { CHROME_LOCALE, i18n, homeHint } from "../src/i18n";
import { sourceNamesFor } from "../shared/language-switch";
import { languageInfo as languageInfoOf } from "../shared/languages";
import { ARABIC_FONT, SERIF } from "../src/lib/theme";
import en from "../src/i18n/en.json";

const MIN = 60_000;
const NOW = Date.UTC(2026, 10, 9, 12, 0);
const unisolated = (s: string) => s.replace(/[⁨⁩]/g, "");

test("language scope gives rtl, locale and fonts for ar and ltr for fr", () => {
  const ar = languageScope("ar");
  assert.equal(ar.lang, "ar");
  assert.equal(ar.dir, "rtl");
  assert.equal(ar.locale, "ar");
  assert.equal(ar.contentFont, ARABIC_FONT);
  const fr = languageScope("fr");
  assert.equal(fr.dir, "ltr");
  assert.equal(fr.locale, "fr");
  assert.equal(fr.contentFont, SERIF);
  // Script, not direction, picks the font: Persian is Arabic script, Hebrew is right to left but not Arabic.
  assert.equal(languageScope("fa").contentFont, ARABIC_FONT);
  assert.equal(languageScope("he").dir, "rtl");
  assert.equal(languageScope("he").contentFont, SERIF);
  // An unknown code still gets a usable scope.
  assert.equal(languageScope("xx").dir, "ltr");
});

test("relative time is localised (fr \"il y a 5 minutes\", ar)", () => {
  assert.equal(languageScope("fr").formatRelative(NOW - 5 * MIN, NOW), "il y a 5 minutes");
  assert.equal(languageScope("fr").formatRelative(NOW - 3 * 60 * MIN, NOW), "il y a 3 heures");
  const ar = languageScope("ar").formatRelative(NOW - 5 * MIN, NOW);
  assert.equal(ar, new Intl.RelativeTimeFormat("ar").format(-5, "minute"));
  assert.match(ar, /\p{Script=Arabic}/u);
  // Older than a day: a date in the content's locale.
  assert.equal(languageScope("fr").formatRelative(NOW - 3 * 24 * 60 * MIN, NOW), languageScope("fr").formatDate(NOW - 3 * 24 * 60 * MIN));
  // formatDate shows the reader's local date, so the time is noon on the 6th in whatever time zone the test runs in.
  assert.equal(languageScope("fr").formatDate(new Date(2026, 10, 6, 12).getTime()), "6 nov.");
  // Unknown time stays blank.
  assert.equal(languageScope("fr").formatRelative(0, NOW), "");
});

test("home hint lists that language's sources via Intl.ListFormat", () => {
  assert.equal(unisolated(homeHint(["Le Monde", "Courrier International"])), "Pick a story from Le Monde and Courrier International, or paste any article link.");
  assert.equal(unisolated(homeHint(["الجزيرة", "BBC Arabic", "فرانس 24"])), "Pick a story from الجزيرة, BBC Arabic and فرانس 24, or paste any article link.");
  // Each name is a bidi isolate, so an Arabic name never reorders the English around it.
  assert.ok(homeHint(["الجزيرة", "BBC Arabic"]).includes("⁨الجزيرة⁩"));
});

test("the sources named are that language's own, sites and followed feeds alike", () => {
  const sites = [{ name: "Le Monde", lang: "fr" }, { name: "الجزيرة", lang: "ar" }];
  const feeds = [{ source: "Courrier International", lang: "fr" }, { source: "Le Monde", lang: "fr" }, { source: "BBC Arabic", lang: "ar" }];
  assert.deepEqual(sourceNamesFor("fr", sites, feeds), ["Le Monde", "Courrier International"]);
  assert.deepEqual(sourceNamesFor("ar", sites, feeds), ["الجزيرة", "BBC Arabic"]);
  assert.deepEqual(sourceNamesFor("es", sites, feeds), []);
});

test("the chrome is English, from one resource file", () => {
  assert.equal(i18n.language, CHROME_LOCALE);
  assert.equal(i18n.t("nav.home"), "Home");
  assert.equal(i18n.t("sources.add"), "Add a newspaper or site");
  assert.equal(i18n.t("findSources.title", { language: "Español" }).replace(/[\u2068\u2069]/g, ""), "Find sources for Español");
  assert.equal(en.nav.readingList, "Reading list");
});

test("content inside a chrome template is a bidi isolate, so an Arabic name never mirrors the row", () => {
  assert.equal(i18n.t("sidebar.readingTime", { source: "الجزيرة", minutes: 4 }), "⁨الجزيرة⁩ · 4 min");
  assert.equal(i18n.t("reader.by", { author: "محمد علي" }), "By ⁨محمد علي⁩");
  assert.equal(i18n.t("findSources.title", { language: "العربية" }), "Find sources for ⁨العربية⁩");
});

test("every template variable that carries content is formatted as content", () => {
  const CONTENT = ["source", "name", "author", "site", "language", "query", "word"];
  const bare: string[] = [];
  const walk = (o: unknown, at: string) => {
    if (typeof o === "string") {
      for (const m of o.matchAll(/\{\{\s*(\w+)\s*(?:,\s*([\w(): ;]+))?\}\}/g)) if (CONTENT.includes(m[1]) && m[2]?.trim() !== "content") bare.push(`${at}: ${m[0]}`);
    } else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, at ? `${at}.${k}` : k);
  };
  walk(en, "");
  assert.deepEqual(bare, []);
});

test("one API for language behaviour: the scope has no rtl flag, only dir, and gives a face over any base", () => {
  assert.equal("rtl" in languageInfoOf("ar"), false);
  assert.equal(languageScope("ar").fontOver("system-ui"), ARABIC_FONT);
  assert.equal(languageScope("fr").fontOver("system-ui"), "system-ui");
});
