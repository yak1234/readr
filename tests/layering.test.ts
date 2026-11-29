// The main process and the code both sides share never reach into the renderer's src/: what both need lives in shared/.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import en from "../src/i18n/en.json";
import { LATEST_FEED_NAME } from "../shared/section-choice";

const ROOT = path.join(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

test("electron/ and shared/ never import from src/", () => {
  const offending = ["electron", "shared"]
    .flatMap((d) => sourceFiles(path.join(ROOT, d)))
    .flatMap((file) =>
      fs.readFileSync(file, "utf8").split("\n").flatMap((line, i) =>
        /(?:from\s+|require\(\s*|import\(\s*)["'](?:\.\.\/)+src\//.test(line) ? [`${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`] : [],
      ),
    );
  assert.deepEqual(offending, []);
});

test("a source's one feed is saved under the name the chrome shows for it", () => {
  assert.equal(LATEST_FEED_NAME, en.sourcePage.latest);
  assert.equal(LATEST_FEED_NAME, en.home.latest);
});
