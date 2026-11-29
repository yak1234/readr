// End-to-end check of browser checks ("verifying your browser…"), on a fixture site served through the news
// session (nothing reaches the network):
//  - a check that passes by itself: Readr waits, then reads the article behind it;
//  - a check that stays: Readr says the site is checking the browser and offers to show the check; nothing is
//    saved; once the reader has passed it in its window (which closes by itself), the article is read;
//  - a page that is nothing like an article is not read as one;
//  - check pages saved by an older Readr are gone from the library.
// Hidden, against its own temporary userData.
//
//   npm run build && npx electron tests/e2e/check-harness.js

const { app, BrowserWindow, session } = require("electron");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { page, sleep, js, waitFor, finish } = require("./fixtures");
const en = require("../../src/i18n/en.json");
const q = JSON.stringify;

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-check-"));
app.setPath("userData", userData);
process.env.READR_NO_SIDECAR = "1";
process.env.READR_HIDDEN = "1";
process.env.READR_SIDECAR_PORT = "18825"; // nothing listens: never a running Readr's real servers
process.env.READR_TTS_PORT = "18826";
process.env.READR_RADIO_BROWSER = "http://127.0.0.1:9";
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
process.env.READR_CHECK_WAIT_MS = "4000"; // a check is given 4 s here, not 20
app.dock?.hide();

const results = {};
const SITE = "https://journal-check.example/";
/** The check page Le Monde's network showed (its words), which reloads the page once it "passes". */
const checkPage = (passesAfterMs) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Client Challenge</title></head><body>
<noscript>JavaScript is disabled in your browser.</noscript>
<p>A required part of this site couldn’t load. This may be due to a browser extension, network issues, or browser settings. Please check your connection, disable any ad blockers, or try using a different browser.</p>
<p>is verifying your browser...</p>
${passesAfterMs ? `<script>setTimeout(() => location.reload(), ${passesAfterMs});</script>` : `<script>setInterval(() => fetch("/passed").then((r) => r.text()).then((t) => t === "yes" && location.reload()), 300);</script>`}
</body></html>`;
const THIN = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Erreur</title></head><body><p>Service momentanément indisponible.</p></body></html>`;

const asked = { clears: 0, stuck: 0 };
let readerPassed = false; // the stuck check passes once the reader has "clicked" in its window
const html = (body) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
function serveFixtures(ses) {
  ses.protocol.handle("https", (req) => {
    const at = new URL(req.url).pathname;
    if (at === "/clears.html") return html(++asked.clears === 1 ? checkPage(1200) : page({ paywalled: false }));
    if (at === "/stuck.html") return html((asked.stuck++, readerPassed) ? page({ paywalled: false }) : checkPage(0));
    if (at === "/passed") return new Response(readerPassed ? "yes" : "no");
    if (at === "/thin.html") return html(THIN);
    return new Response("not found", { status: 404 });
  });
}

const openUrl = (url) => `(() => {
  [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Add article").click();
  return new Promise((r) => setTimeout(() => {
    const input = document.querySelector("input[placeholder^='Paste']");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${q(url)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.form.requestSubmit();
    r(true);
  }, 300));
})()`;
const savedTitles = (win) => js(win, `window.readr.library().then((l) => l.map((a) => a.title))`);
const button = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${q(label)})`;

async function run() {
  // A library an older Readr left: one check page saved as an article, beside a real one.
  {
    const { openDb } = require("../../dist-electron/electron/db/index.js");
    const file = path.join(userData, "readr.db");
    await (await openDb(file)).destroy();
    const db = new DatabaseSync(file);
    db.prepare("delete from kysely_migration where name = '0007-remove-browser-check-pages'").run();
    const add = db.prepare("insert into articles (id, url, lang, title, source, kind, added_at, summary_json, body_json) values (?, ?, 'fr', ?, 'Le Monde', 'article', ?, ?, ?)");
    const summary = (title) => JSON.stringify({ subtitle: "", author: "", date: "", readingTime: 1, imageUrl: "", progress: 0, savedAt: new Date().toISOString(), title });
    add.run("oldcheck", "https://www.lemonde.fr/old-check.html", "Client Challenge", Date.now(), summary("Client Challenge"), JSON.stringify({ blocks: [{ type: "p", sentences: ["A required part of this site couldn’t load."] }, { type: "p", sentences: ["is verifying your browser..."] }] }));
    add.run("oldreal", "https://www.lemonde.fr/old-real.html", "Un vrai article", Date.now(), summary("Un vrai article"), JSON.stringify({ blocks: [{ type: "p", sentences: ["Le port rouvre son marché aux poissons ce matin."] }] }));
    db.close();
  }

  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  serveFixtures(session.fromPartition("persist:readr"));
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
  await waitFor(win, `${button("Add article")}`, "the sidebar");
  await js(win, `window.readr.libraryState("fr")`);

  // 0. The old check page is gone; the real article stayed.
  const before = await savedTitles(win);
  results.oldCheckPageRemoved = !before.includes("Client Challenge") && before.includes("Un vrai article");
  if (!results.oldCheckPageRemoved) console.log("library: " + q(before));

  // 1. A check that passes by itself: the article behind it is what opens, and what is saved.
  await js(win, openUrl(`${SITE}clears.html`));
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "the article behind the check", 15000);
  results.waitedForCheck = asked.clears === 2 && (await js(win, `document.querySelectorAll(".readr-sentence").length`)) === 9;
  results.checkNeverShownAsArticle = !(await js(win, `document.body.innerText.includes("verifying your browser")`));
  const afterClears = await savedTitles(win);
  results.articleSaved = afterClears.filter((t) => t.includes("archives oubliées")).length === 1 && !afterClears.includes("Client Challenge");

  // 2. A check that stays: Readr says so, offers to show it, and saves nothing.
  await js(win, openUrl(`${SITE}stuck.html`));
  // The site's name is isolated content inside the English line.
  await waitFor(win, `/\\u2068journal-check\\.example\\u2069 is checking your browser/.test(document.body.innerText)`, "the browser-check notice", 15000);
  results.checkNotice = await js(win, `document.body.innerText.includes(${q(en.app.browserCheckBody)}) && Boolean(${button(en.app.showCheck)}) && Boolean(${button(en.app.tryAgain)})`);
  results.stuckNotSaved = JSON.stringify(await savedTitles(win)) === JSON.stringify(afterClears);

  // The reader shows the check and passes it there: its window closes by itself and the article is read.
  await js(win, `${button(en.app.showCheck)}.click()`);
  let checkWin;
  for (let i = 0; i < 50 && !checkWin; i++) {
    await sleep(100);
    checkWin = BrowserWindow.getAllWindows().find((w) => w !== win && w.webContents.getURL().includes("stuck.html"));
  }
  results.checkWindowOpened = Boolean(checkWin) && !checkWin.isVisible(); // hidden only because this is a test
  results.checkWindowSameSession = Boolean(checkWin) && checkWin.webContents.session === session.fromPartition("persist:readr");
  await sleep(800);
  results.checkWindowWaits = Boolean(checkWin) && !checkWin.isDestroyed();
  readerPassed = true; // the reader passes the check
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées") && !document.body.innerText.includes("is checking your browser")`, "the article once the check is passed", 15000);
  results.checkWindowClosedItself = !checkWin || checkWin.isDestroyed();
  results.readAfterPassing = (await savedTitles(win)).filter((t) => t.includes("archives oubliées")).length === 2;

  // 3. A page that is nothing like an article is not read as one, and not saved.
  const beforeThin = await savedTitles(win);
  await js(win, openUrl(`${SITE}thin.html`));
  await waitFor(win, `document.body.innerText.includes(${q(en.app.openFailed)})`, "the thin page refused", 15000);
  results.thinPageRefused = await js(win, `document.body.innerText.includes("This page doesn't look like an article.")`);
  results.thinNotSaved = JSON.stringify(await savedTitles(win)) === JSON.stringify(beforeThin);
}

run()
  .then(() => finish(app, "CHECK_RESULTS", results))
  .catch((err) => {
    console.log("CHECK_FAILED " + err.message + " " + q(results));
    app.exit(1);
  });
