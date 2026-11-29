import test from "node:test";
import assert from "node:assert/strict";
import { lookup } from "../electron/sidecar";

test("a word clicked after an emoji is sent to the sidecar at its code-point offset", async () => {
  const sent: unknown[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ word: "y" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const sentence = "😀 il y, a";
    assert.equal(sentence.indexOf("y"), 6); // UTF-16: the emoji is two units
    await lookup("y", sentence, "fr", "en", 6);
    await lookup("y", sentence, "fr", "en");
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal((sent[0] as { offset?: number }).offset, 5);
  assert.equal((sent[1] as { offset?: number }).offset, undefined);
});
