import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoliteness, siteOf } from "../electron/polite";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a site's hosts are one site; other sites are others", () => {
  assert.equal(siteOf("https://www.lemonde.fr/international/rss_full.xml"), "lemonde.fr");
  assert.equal(siteOf("https://journal.lemonde.fr/"), "lemonde.fr");
  assert.equal(siteOf("https://www.courrierinternational.com/feed/all/rss.xml"), "courrierinternational.com");
  assert.equal(siteOf("http://127.0.0.1:8080/a"), "127.0.0.1");
});

test("one site is visited one at a time, with a gap between starts", async () => {
  const polite = createPoliteness(60);
  let running = 0;
  let most = 0;
  const starts: number[] = [];
  const task = async () => {
    starts.push(Date.now());
    most = Math.max(most, ++running);
    await sleep(20);
    running--;
  };
  await Promise.all(["a", "b", "c"].map((p) => polite.visit(`https://www.lemonde.fr/${p}`, task)));
  assert.equal(most, 1);
  assert.ok(starts[1] - starts[0] >= 50 && starts[2] - starts[1] >= 50, `gaps: ${starts[1] - starts[0]}, ${starts[2] - starts[1]}`);
});

test("different sites don't wait for each other", async () => {
  const polite = createPoliteness(200);
  const started: string[] = [];
  const slow = (name: string) => async () => {
    started.push(name);
    await sleep(80);
  };
  const all = Promise.all([polite.visit("https://www.lemonde.fr/a", slow("lemonde")), polite.visit("https://www.aljazeera.net/a", slow("aljazeera"))]);
  await sleep(30);
  assert.deepEqual(started.sort(), ["aljazeera", "lemonde"]);
  await all;
});

test("what the reader opened goes ahead of the loads still waiting", async () => {
  const polite = createPoliteness(10);
  const order: string[] = [];
  const task = (name: string) => async () => void order.push(name);
  await Promise.all([
    polite.visit("https://www.lemonde.fr/feed1", task("feed1")),
    polite.visit("https://www.lemonde.fr/feed2", task("feed2")),
    polite.visit("https://www.lemonde.fr/feed3", task("feed3")),
    polite.visit("https://www.lemonde.fr/article", task("article"), { urgent: true }),
  ]);
  assert.deepEqual(order, ["feed1", "article", "feed2", "feed3"]);
});

test("a failed visit fails alone; the site's queue carries on", async () => {
  const polite = createPoliteness(10);
  const failed = polite.visit("https://www.lemonde.fr/a", async () => {
    throw new Error("HTTP 500");
  });
  const next = polite.visit("https://www.lemonde.fr/b", async () => "ok");
  await assert.rejects(failed, /HTTP 500/);
  assert.equal(await next, "ok");
});
