import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { groupCookieSites, listBrowserSites, parseCookieJar } from "../electron/browser-login";
import { FEEDS, SECTIONS, SITES } from "../electron/sites";
import { mergeSources } from "../electron/sources";
import { CATALOG } from "../electron/catalog";

const cookie = (domain: string, name = "c") => ({ domain, path: "/", secure: true, httpOnly: false, expires: 0, name, value: "v" });

test("groupCookieSites merges subdomains into the registrable domain", () => {
  const jar = [".lemonde.fr", "www.lemonde.fr", "abo.lemonde.fr", ".lemonde.fr"].map((d) => cookie(d));
  assert.deepEqual(groupCookieSites(jar), [{ site: "lemonde.fr", cookies: 4 }]);
});

test("groupCookieSites understands co.uk-style suffixes", () => {
  assert.deepEqual(groupCookieSites([cookie("www.bbc.co.uk"), cookie(".bbc.co.uk")]), [{ site: "bbc.co.uk", cookies: 2 }]);
});

test("groupCookieSites drops Google and YouTube hosts", () => {
  const jar = [cookie("accounts.google.com"), cookie(".youtube.com"), cookie(".google.fr"), cookie(".gstatic.com"), cookie(".lemonde.fr")];
  assert.deepEqual(groupCookieSites(jar).map((s) => s.site), ["lemonde.fr"]);
});

test("groupCookieSites sorts by cookie count, then name, and ignores IPs and bare hosts", () => {
  const jar = [cookie("a.fr"), cookie("b.fr"), cookie("b.fr"), cookie("c.fr"), cookie("localhost"), cookie("127.0.0.1")];
  assert.deepEqual(groupCookieSites(jar), [{ site: "b.fr", cookies: 2 }, { site: "a.fr", cookies: 1 }, { site: "c.fr", cookies: 1 }]);
});

test("listBrowserSites groups the exported jar and deletes the temporary export", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "readr-fakeytdlp-"));
  const fake = path.join(dir, "yt-dlp");
  const jarText = "# Netscape HTTP Cookie File\n.lemonde.fr\tTRUE\t/\tTRUE\t0\ta\tSECRET\n.google.com\tTRUE\t/\tTRUE\t0\tb\tSECRET\n";
  fs.writeFileSync(path.join(dir, "jar.txt"), jarText);
  fs.writeFileSync(fake, `#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = "--cookies" ]; then cp "${dir}/jar.txt" "$2"; echo "$2" > "${dir}/where"; fi; shift; done\n`, { mode: 0o755 });
  const prev = process.env.READR_YTDLP;
  process.env.READR_YTDLP = fake;
  try {
    const sites = await listBrowserSites("vivaldi");
    assert.deepEqual(sites, [{ site: "lemonde.fr", cookies: 1 }]);
    assert.ok(!fs.existsSync(path.dirname(fs.readFileSync(path.join(dir, "where"), "utf8").trim())), "temp jar directory is gone");
    assert.ok(!JSON.stringify(sites).includes("SECRET"), "no cookie values leave the module");
  } finally {
    if (prev === undefined) delete process.env.READR_YTDLP;
    else process.env.READR_YTDLP = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseCookieJar still reads httpOnly lines", () => {
  assert.equal(parseCookieJar("#HttpOnly_.a.fr\tTRUE\t/\tTRUE\t0\tn\tv\n")[0].httpOnly, true);
});

test("Le Figaro is no longer built in (sites, feeds, sections, catalogue)", () => {
  for (const list of [JSON.stringify(SITES), JSON.stringify(FEEDS), JSON.stringify(SECTIONS), JSON.stringify(CATALOG)]) {
    assert.ok(!/figaro/i.test(list));
  }
});

test("a user's own Le Figaro source still works", () => {
  const user = [{
    id: "src-figaro", name: "Le Figaro", lang: "fr" as const, homepage: "https://www.lefigaro.fr/",
    hosts: ["lefigaro.fr", "www.lefigaro.fr"], feeds: [{ name: "Actualités", url: "https://www.lefigaro.fr/rss/figaro_actualites.xml" }],
  }];
  const merged = mergeSources(SITES, FEEDS, user);
  assert.ok(merged.sites.some((s) => s.id === "src-figaro" && s.hosts.includes("lefigaro.fr")));
  assert.ok(merged.feeds.some((f) => f.source === "Le Figaro"));
});
