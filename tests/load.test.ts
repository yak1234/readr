import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAll } from "../src/lib/load";

test("loadAll finishes with true when every load works", async () => {
  assert.equal(await loadAll([async () => 1, () => Promise.resolve(2)]), true);
});

test("loadAll still finishes, with false, when a load rejects or throws", async () => {
  let ran = 0;
  const ok = async () => void ran++;
  assert.equal(await loadAll([ok, () => Promise.reject(new Error("stations")), ok]), false);
  assert.equal(await loadAll([ok, () => { throw new Error("sync"); }]), false);
  assert.equal(ran, 3);
  assert.equal(await loadAll([]), true);
});
