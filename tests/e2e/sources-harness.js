// Real-network check of sources: adds catalogue sources and a site by URL
// (default lorientlejour.com), lists its articles, extracts one, and saves a
// screenshot of Accueil. Invisible window, temporary profile. What it found is
// printed as SOURCES_DETAILS; its checks go through fixtures' finish, so the
// exit code is 0 only when they all passed.
//
//   npm run build && npx electron tests/e2e/sources-harness.js <outDir> [site]

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sleep, js, screenshots, chooseLang, finish } = require("./fixtures");

const args = process.argv.slice(2).filter((a) => !a.endsWith(".js") && a !== ".");
const outDir = path.resolve(args[0] ?? path.join(os.tmpdir(), "readr-sources"));
const site = args[1] ?? "lorientlejour.com";
fs.mkdirSync(outDir, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "readr-sources-")));
process.env.READR_HIDDEN = "1";
process.env.READR_NO_SIDECAR = "1";
process.env.READR_SIDECAR_PORT = "18797"; // nothing listens: never a running Readr's real servers
process.env.READR_TTS_PORT = "18798";
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
app.dock?.hide();

/** What the run found (data, printed); the checks are derived from it at the end. */
const details = {};
const shot = screenshots(outDir);

async function run() {
  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
  await sleep(1000);

  for (const id of ["france24-fr", "aljazeera-ar"]) {
    await js(win, `window.readr.addCatalogSource(${JSON.stringify(id)})`);
  }
  const found = await js(win, `window.readr.discoverSource(${JSON.stringify(site)})`);
  details.discovered = found.ok ? { name: found.source.name, lang: found.source.lang, feedUrl: found.source.feedUrl } : found.error;
  if (found.ok) await js(win, `window.readr.addSource(${JSON.stringify({ ...found.source, lang: "fr" })})`);

  const feeds = await js(win, `window.readr.feeds()`);
  const added = feeds.filter((f) => !f.id.startsWith("lemonde") && !f.id.startsWith("courrier") && !f.id.startsWith("lefigaro"));
  details.feeds = {};
  for (const f of added) {
    const r = await js(win, `window.readr.fetchFeed(${JSON.stringify(f.id)})`);
    details.feeds[f.source] = r.ok ? { items: r.items.length, first: r.items[0]?.title?.slice(0, 70), image: Boolean(r.items[0]?.imageUrl) } : r.error;
  }

  // Extract the first article from the added site.
  const own = added.find((f) => f.source === details.discovered?.name);
  if (own) {
    const r = await js(win, `window.readr.fetchFeed(${JSON.stringify(own.id)})`);
    const link = r.items?.[0]?.link;
    if (link) {
      const ex = await js(win, `window.readr.extract(${JSON.stringify(link)})`);
      details.article = ex.ok ? { title: ex.article.title, lang: ex.article.language, paywalled: ex.paywalled, sentences: ex.article.blocks.flatMap((b) => b.sentences).length } : ex.error;
    }
  }

  // Reload so the sidebar/home pick up the sources, then photograph Accueil.
  win.webContents.reload();
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  await sleep(15000);
  // Accueil shows one language at a time: French first, then Arabic through the switch.
  details.homeSections = await js(win, `[...document.querySelectorAll("[data-home-lang]")].map((s) => s.dataset.homeLang)`);
  details.homeFrenchOnly = JSON.stringify(details.homeSections) === '["fr"]';
  await shot(win, "home-top");
  await chooseLang(win, "ar");
  await sleep(15000);
  details.arabicSections = await js(win, `[...document.querySelectorAll("[data-home-lang]")].map((s) => s.dataset.homeLang)`);
  details.arabicRtl = await js(win, `document.querySelector("[data-home-lang=ar]")?.getAttribute("dir") === "rtl"`);
  details.arabicStories = await js(win, `document.querySelectorAll("[data-home-lang=ar] button").length`);
  details.arabicCatalogue = await js(win, `(() => { const c = document.querySelector("[data-catalog]")?.textContent ?? ""; return c.includes("الجزيرة") && !c.includes("France 24"); })()`);
  await shot(win, "home-arabic");
}

/** What the run must have shown, from what it found. Every value must be exactly true. */
function checks(d) {
  const feeds = Object.values(d.feeds ?? {});
  return {
    siteDiscovered: typeof d.discovered === "object" && Boolean(d.discovered?.feedUrl),
    feedsListStories: feeds.length > 0 && feeds.every((f) => typeof f === "object" && f.items > 0),
    articleExtracted: typeof d.article === "object" && d.article?.sentences > 0,
    homeFrenchOnly: d.homeFrenchOnly === true,
    arabicHome: JSON.stringify(d.arabicSections) === '["ar"]' && d.arabicRtl === true && d.arabicStories > 0,
    arabicCatalogue: d.arabicCatalogue === true,
  };
}

run()
  .then(() => true, (e) => ((details.error = String(e && e.message ? e.message : e)), false))
  .then((completed) => {
    console.log("SOURCES_DETAILS " + JSON.stringify(details));
    finish(app, "SOURCES_RESULTS", { completed, ...checks(details) });
  });
