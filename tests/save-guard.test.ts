import { test } from "node:test";
import assert from "node:assert/strict";
import { lookupAllowsSave } from "../src/lib/save-guard";

test("a word can be added only once its lookup has answered", () => {
  assert.equal(lookupAllowsSave("ready"), true);
  assert.equal(lookupAllowsSave("loading"), false);
  assert.equal(lookupAllowsSave("offline"), false);
});
