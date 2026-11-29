import { test } from "node:test";
import assert from "node:assert/strict";
import { createUpdateCheck, newerRelease, RELEASES_PAGE } from "../electron/update-check";

const release = (tag: string, over: Record<string, unknown> = {}) => ({ tag_name: tag, html_url: `${RELEASES_PAGE}/tag/${tag}`, draft: false, prerelease: false, ...over });

test("a later release is offered, with its page", () => {
  assert.deepEqual(newerRelease("0.1.0", release("v0.1.1")), { version: "0.1.1", url: `${RELEASES_PAGE}/tag/v0.1.1` });
  assert.deepEqual(newerRelease("0.9.0", release("0.10.0")), { version: "0.10.0", url: `${RELEASES_PAGE}/tag/0.10.0` });
});

test("the same or an earlier release is not", () => {
  assert.equal(newerRelease("0.1.0", release("v0.1.0")), null);
  assert.equal(newerRelease("0.2.0", release("v0.1.9")), null);
});

test("drafts, pre-releases and answers that aren't a release are ignored", () => {
  assert.equal(newerRelease("0.1.0", release("v0.2.0", { draft: true })), null);
  assert.equal(newerRelease("0.1.0", release("v0.2.0", { prerelease: true })), null);
  assert.equal(newerRelease("0.1.0", release("v0.2.0-beta.1")), null);
  assert.equal(newerRelease("0.1.0", release("nightly")), null);
  for (const junk of [null, undefined, "v9.9.9", 7, [], {}, { message: "API rate limit exceeded" }]) assert.equal(newerRelease("0.1.0", junk), null);
});

test("the link always leads to Readr's own releases", () => {
  assert.equal(newerRelease("0.1.0", release("v0.2.0", { html_url: "https://example.com/Readr.dmg" }))?.url, RELEASES_PAGE);
  assert.equal(newerRelease("0.1.0", release("v0.2.0", { html_url: undefined }))?.url, RELEASES_PAGE);
});

test("the check asks at most once per interval, and a failure means no update", async () => {
  let asked = 0;
  let now = 0;
  let answer: () => Promise<unknown> = async () => release("v0.2.0");
  const check = createUpdateCheck({ current: "0.1.0", load: () => (asked++, answer()), everyMs: 1000, now: () => now });
  assert.equal((await check.latest())?.version, "0.2.0");
  assert.equal((await check.latest())?.version, "0.2.0");
  assert.equal(asked, 1);
  now = 1500;
  answer = async () => {
    throw new Error("offline");
  };
  // Offline later: what was found earlier still stands.
  assert.equal((await check.latest())?.version, "0.2.0");
  assert.equal(asked, 2);

  const offline = createUpdateCheck({ current: "0.1.0", load: answer, everyMs: 1000, now: () => now });
  assert.equal(await offline.latest(), null);
});

test("a failed check is tried again after 15 minutes; a successful one waits its interval", async () => {
  const MIN = 60 * 1000;
  let now = 0;
  let asked = 0;
  const failing = createUpdateCheck({ current: "0.1.0", load: () => (asked++, Promise.reject(new Error("offline"))), now: () => now });
  await failing.latest();
  now = 10 * MIN;
  await failing.latest();
  assert.equal(asked, 1, "not before 15 minutes");
  now = 16 * MIN;
  await failing.latest();
  assert.equal(asked, 2);

  now = 0;
  asked = 0;
  const working = createUpdateCheck({ current: "0.1.0", load: async () => (asked++, release("v0.2.0")), now: () => now });
  await working.latest();
  now = 16 * MIN;
  await working.latest();
  assert.equal(asked, 1);
});
