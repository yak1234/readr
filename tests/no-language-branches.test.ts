// Language behaviour comes from shared/languages.json (languageScope / languageInfo), never from code checking a
// language code; and the chrome is English, from src/i18n/en.json.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { i18n } from "../src/i18n";
import { LANGUAGES } from "../shared/languages";

const ROOT = path.join(import.meta.dirname, "..");
/** shared/languages.* is where language specifics live; migrations are history and stay as written. */
const EXCLUDED = [/^shared\/languages\./, /^electron\/db\/migrations\//];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const files = ["src", "electron", "shared"]
  .flatMap((d) => sourceFiles(path.join(ROOT, d)))
  .map((file) => ({ file: path.relative(ROOT, file), text: fs.readFileSync(file, "utf8") }))
  .filter(({ file }) => !EXCLUDED.some((x) => x.test(file)));
const src = files.filter(({ file }) => file.startsWith("src/"));

/** Every line matching `pattern`, as "file:line: text" (comments skipped). */
function offending(pattern: RegExp, among = files): string[] {
  return among.flatMap(({ file, text }) =>
    text.split("\n").flatMap((line, i) => {
      const code = line.replace(/\/\*.*?\*\//g, "").replace(/\/\/.*$/, "").replace(/^\s*\/?\*.*$/, "");
      return pattern.test(code) ? [`${file}:${i + 1}: ${line.trim()}`] : [];
    }),
  );
}

/** Every language code Readr knows, as a regex alternation ("ar|fr|zh-Hant|…"). */
const CODES = Object.keys(LANGUAGES).sort((a, b) => b.length - a.length).map((c) => c.replace("-", "\\-")).join("|");
const lit = `["'\`](?:${CODES})["'\`]`;

test("no code branches on a language code", () => {
  assert.deepEqual(offending(new RegExp(`${lit}\\s*[!=]==|[!=]==\\s*${lit}`)), [], "compared with === or !==");
  assert.deepEqual(offending(new RegExp(`case\\s+${lit}\\s*:`)), [], "a switch case");
  assert.deepEqual(offending(new RegExp(`\\[\\s*${lit}(\\s*,\\s*${lit})+\\s*\\]`)), [], "a list of codes (.includes, ordering)");
  assert.deepEqual(offending(new RegExp(`startsWith\\(\\s*${lit}`)), [], "startsWith a code");
  const key = `(?:${CODES}|${lit})`;
  const entry = `${key}\\s*:\\s*["'\`][^"'\`]*["'\`]`;
  assert.deepEqual(offending(new RegExp(`\\{\\s*${entry}\\s*,\\s*${entry}\\s*,\\s*${entry}`)), [], "a per-language table of strings");
});

test("no hard-coded content locale, nor Arabic-script copy in the chrome", () => {
  assert.deepEqual(offending(/toLocale\w*String\(\s*["'](fr|ar)/), []);
  assert.deepEqual(offending(/["'](fr-FR|ar-[A-Z]{2})["']/), []);
  // Chrome only: catalogue names, seeded stations and Arabic normalisation are content and data.
  assert.deepEqual(offending(/\p{Script=Arabic}/u, src), []);
});

test("every chrome key the components use is in en.json", () => {
  // t("key"), and the label tables' keys ({ label: "review.again" }); tsc checks them too (src/i18n/i18next.d.ts).
  const keys = new Set(src.flatMap(({ text }) => [...text.matchAll(/(?:\bt\(\s*|\blabel:\s*)"([a-z]\w*\.[\w.]+)"/g)].map((m) => m[1])));
  assert.ok(keys.size > 50, `only ${keys.size} keys found`);
  assert.deepEqual([...keys].filter((k) => !i18n.exists(k) && !i18n.exists(`${k}_other`)), []);
});
