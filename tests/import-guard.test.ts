import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { allowedSites } from "../electron/import-guard";
import { createModel } from "../electron/decision-model";
import { parseHomepage } from "../shared/site-kinds";

const listed = ["lemonde.fr", "bbc.co.uk", "co.uk", "google.com", "127.0.0.1:8080"];

test("importLogins(['google.com','co.uk','notlisted.com']) writes nothing", () => {
  assert.deepEqual(allowedSites(["google.com", "co.uk", "notlisted.com"], listed), []);
});

test("only listed registrable domains pass; paths, ports, IPs and non-strings do not", () => {
  const asked = ["lemonde.fr", "bbc.co.uk", "127.0.0.1:8080", "x.com/path?", "lemonde.fr", "www.lemonde.fr", "LEMONDE.FR", 5, "http://lemonde.fr"];
  assert.deepEqual(allowedSites(asked, [...listed, "x.com/path?", "www.lemonde.fr", "LEMONDE.FR"]), ["lemonde.fr", "bbc.co.uk"]);
  assert.deepEqual(allowedSites("lemonde.fr", listed), []);
});

function fakeChild() {
  const c = new EventEmitter() as EventEmitter & { killed: number; kill: () => boolean };
  c.killed = 0;
  c.kill = () => (c.killed++, c.emit("exit"), true);
  return c;
}

function harness(healthy = async () => true) {
  const children: ReturnType<typeof fakeChild>[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const model = createModel({
    binary: () => "/fake/llama-server",
    freePort: async () => (await gate, 5000 + children.length),
    spawn: () => { const c = fakeChild(); children.push(c); return c as unknown as ChildProcess; },
    healthy,
    sleep: () => new Promise((r) => setImmediate(r)),
    timeoutMs: 5000,
  });
  return { model, children, release };
}

test("stopping while the port is still being found spawns nothing", async () => {
  const { model, children, release } = harness();
  model.start();
  model.stop();
  release();
  assert.equal(await model.port(), null);
  await new Promise((r) => setImmediate(r));
  assert.equal(children.length, 0);
  assert.equal(model.state(), "none");
});

test("stop then reopen runs exactly one server, and the cancelled start never spawns", async () => {
  const { model, children, release } = harness();
  model.start();
  model.stop();
  model.start();
  release();
  assert.equal(await model.port(), 5000);
  assert.equal(children.length, 1);
  assert.equal(model.state(), "ready");
  model.stop();
  assert.equal(children[0].killed, 1);
  assert.equal(model.state(), "none");
});

test("stopping while waiting for the server kills it and ends the wait", async () => {
  let calls = 0;
  const { model, children, release } = harness(async () => (calls++, false));
  model.start();
  const p = model.port();
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(model.state(), "loading");
  model.stop();
  assert.equal(await p, null);
  assert.equal(children[0].killed >= 1, true);
  assert.ok(calls < 100);
});

test("start is idempotent while running", async () => {
  const { model, children, release } = harness();
  model.start();
  model.start();
  release();
  await model.port();
  assert.equal(children.length, 1);
  model.stop();
});

test("homepage text decodes named and numeric entities and keeps apostrophes in double-quoted attributes", () => {
  const html = `<title>franceinfo - Actualit&eacute;s &#233;t&#x27;&amp;</title><meta name="description" content="L'info en direct &laquo; maintenant &raquo;">`;
  assert.deepEqual(parseHomepage(html), { title: "franceinfo - Actualités ét'&", description: "L'info en direct « maintenant »" });
});
