import { test } from "node:test";
import assert from "node:assert/strict";
import { createAudioFocus } from "../src/lib/audio-focus";

test("claiming audio stops every other player, not the claimant, and resumes nothing", () => {
  const focus = createAudioFocus();
  const stopped: string[] = [];
  focus.register("radio", () => stopped.push("radio"));
  focus.register("reader", () => stopped.push("reader"));
  focus.register("clip", () => stopped.push("clip"));
  focus.claim("clip");
  assert.deepEqual(stopped.sort(), ["radio", "reader"]);
  stopped.length = 0;
  focus.claim("reader");
  assert.deepEqual(stopped.sort(), ["clip", "radio"]);
});

test("an unregistered player is no longer stopped", () => {
  const focus = createAudioFocus();
  const stopped: string[] = [];
  const off = focus.register("reader", () => stopped.push("reader"));
  off();
  focus.claim("clip");
  assert.deepEqual(stopped, []);
});

test("a player that throws while stopping doesn't keep the others playing", () => {
  const focus = createAudioFocus();
  const stopped: string[] = [];
  focus.register("radio", () => {
    throw new Error("no audio element");
  });
  focus.register("reader", () => stopped.push("reader"));
  assert.doesNotThrow(() => focus.claim("clip"));
  assert.deepEqual(stopped, ["reader"]);
});

test("re-registering replaces the earlier stop function", () => {
  const focus = createAudioFocus();
  const stopped: string[] = [];
  const offOld = focus.register("clip", () => stopped.push("old"));
  focus.register("clip", () => stopped.push("new"));
  offOld(); // a stale unregister doesn't remove the newer one
  focus.claim("radio");
  assert.deepEqual(stopped, ["new"]);
});
