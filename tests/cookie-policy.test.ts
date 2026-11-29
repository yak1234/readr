import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieAllowed, hostsForHomepage } from "../electron/cookie-policy";

const news = ["lemonde.fr", "www.lemonde.fr", "news.google.com", "youtube.com", "www.youtube.com"];

test("news-site cookies are imported", () => {
  assert.equal(cookieAllowed(".lemonde.fr", news), true);
  assert.equal(cookieAllowed("www.lemonde.fr", news), true);
});

test("Google and YouTube cookies are never imported, even if a source lists them", () => {
  for (const d of [".google.com", "accounts.google.com", ".youtube.com", "www.youtube.com", ".youtu.be", ".gstatic.com", ".google.fr", "news.google.com"]) {
    assert.equal(cookieAllowed(d, news), false, d);
  }
});

test("a parent domain doesn't match unrelated subdomains", () => {
  assert.equal(cookieAllowed(".notlemonde.fr", ["lemonde.fr"]), false);
  assert.equal(cookieAllowed(".fr", ["lemonde.fr"]), false);
});

test("hosts come from the homepage, and Google/YouTube homepages are refused", () => {
  assert.deepEqual(hostsForHomepage("https://www.lorientlejour.com/"), ["lorientlejour.com", "www.lorientlejour.com"]);
  assert.throws(() => hostsForHomepage("https://www.youtube.com/@FRANCE24"));
  assert.throws(() => hostsForHomepage("https://news.google.com/"));
});
