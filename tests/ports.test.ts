import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { helperPorts, pinnedPorts, whoAnswers } from "../electron/ports";

test("free ports are three different numbers", async () => {
  const p = await helperPorts({});
  assert.equal(p.pinned, false);
  assert.equal(new Set([p.sidecar, p.tts, p.runner]).size, 3);
  for (const n of [p.sidecar, p.tts, p.runner]) assert.ok(n > 1024);
});

test("pinned ports are used as given, the runner one above the voice port", async () => {
  assert.deepEqual(await helperPorts({ READR_SIDECAR_PORT: "9001", READR_TTS_PORT: "9002" }), { sidecar: 9001, tts: 9002, runner: 9003, pinned: true });
});

async function serving(body: string, run: (base: string) => Promise<void>) {
  const server = http.createServer((_req, res) => res.end(body));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

test("a stranger on the default port is not taken for the helper", async () => {
  await serving(`{"ok":true}`, async (base) => assert.equal(await whoAnswers(base), "stranger"));
  await serving(`<html>hello</html>`, async (base) => assert.equal(await whoAnswers(base), "stranger"));
  await serving(`{"ok":false,"app":"readr"}`, async (base) => assert.equal(await whoAnswers(base), "ours"));
});

test("a port nobody listens on is free to start on", async () => {
  const { sidecar } = await helperPorts({});
  assert.equal(await whoAnswers(`http://127.0.0.1:${sidecar}`), "nobody");
});

test("before the helpers start, nothing points at a well-known port", () => {
  assert.deepEqual(pinnedPorts({}), { sidecar: 0, tts: 0, runner: 0, pinned: false });
  assert.deepEqual(pinnedPorts({ READR_TTS_PORT: "9002" }), { sidecar: 8765, tts: 9002, runner: 9003, pinned: true });
});
