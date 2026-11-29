import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { helperLog } from "../electron/helper-log";

const temp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "readr-log-")), "logs", "helpers.log");

test("lines are appended with their tag", () => {
  const file = temp();
  const log = helperLog(file);
  log("sidecar", "Loading models\nReady\n");
  log("tts", Buffer.from("Magpie ready"));
  const lines = fs.readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z \[sidecar\] Loading models$/);
  assert.match(lines[2], /\[tts\] Magpie ready$/);
});

test("a full log is moved aside once", () => {
  const file = temp();
  const log = helperLog(file, 100);
  log("sidecar", "x".repeat(150));
  log("sidecar", "after");
  assert.match(fs.readFileSync(`${file}.1`, "utf8"), /x{150}/);
  assert.match(fs.readFileSync(file, "utf8"), /after/);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /xxx/);
});
