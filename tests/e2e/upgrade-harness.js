// End-to-end check of a failed library upgrade: an unreadable vocab.json stops the upgrade,
// Readr shows "Couldn't upgrade your library", and Try again works once the file is readable.
// Runs hidden, against its own temporary userData.
//
//   npm run build && npx electron tests/e2e/upgrade-harness.js

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sleep, js, waitFor, finish } = require("./fixtures");

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-upgrade-"));
app.setPath("userData", userData);
const libraryDir = path.join(userData, "library");
fs.mkdirSync(libraryDir, { recursive: true });
const vocabFile = path.join(libraryDir, "vocab.json");
fs.writeFileSync(vocabFile, '[{"id": "w1", "word": "chat", '); // cut off mid-write
const brokenBytes = fs.readFileSync(vocabFile);

process.env.READR_NO_SIDECAR = "1";
process.env.READR_HIDDEN = "1";
process.env.READR_SIDECAR_PORT = "18775"; // nothing listens: never a running Readr's real servers
process.env.READR_TTS_PORT = "18776";
process.env.READR_RADIO_BROWSER = "http://127.0.0.1:9";
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
app.dock?.hide();

const results = {};

async function run() {
  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));

  await waitFor(win, `document.querySelector("[data-upgrade-failed]")`, "upgrade-failed screen");
  results.failedScreen = await js(win, `(() => { const t = document.querySelector("[data-upgrade-failed]").innerText; return t.includes("Couldn't upgrade your library") && t.includes("Your saved articles and words are safe in their old files. Nothing was changed.") && t.includes("Try again") && t.includes("Show the library folder"); })()`);
  results.libraryEmptyWhileFailed = await js(win, `Promise.all([window.readr.library(), window.readr.cardsList("fr")]).then(([l, c]) => l.length === 0 && c.length === 0)`);
  results.addRefusedWhileFailed = await js(win, `window.readr.cardsAdd({ lang: "fr", form: "x", translation: "", definition: null, example: { sentence: "x.", sentenceTranslation: null, sourceKind: "article", sourceId: null, sourceTitle: null, sourceUrl: null } }).then((added) => added === null, () => true)`);
  results.fileUntouchedAfterFailure = fs.readFileSync(vocabFile).equals(brokenBytes);

  // The user repairs the file (say, from a backup) and presses Try again.
  fs.writeFileSync(vocabFile, JSON.stringify([{ id: "w1", word: "chat", lemma: "chat", gloss: "cat", sentence: "Le chat dort.", sentenceTranslation: "The cat sleeps.", articleUrl: "https://www.lemonde.fr/x.html", articleTitle: "X", addedAt: "2026-01-01T00:00:00.000Z" }]));
  await js(win, `document.querySelector("[data-upgrade-retry]").click()`);
  await waitFor(win, `!document.querySelector("[data-upgrade-failed]") && document.body.innerText.includes(${JSON.stringify(require("../../src/i18n/en.json").nav.home)})`, "app after Try again");
  results.retryShowsApp = true;
  results.wordUpgraded = await js(win, `window.readr.cardsList("fr").then(async (l) => l.length === 1 && l[0].form === "chat" && l[0].translation === "cat" && (await window.readr.cardsExamples(l[0].id)).map((e) => e.id).join() === "w1")`);
}

run()
  .then(() => {
    finish(app, "E2E_UPGRADE_RESULTS", results);
  })
  .catch((err) => {
    console.log("E2E_UPGRADE_FAILED " + err.message + " " + JSON.stringify(results));
    app.exit(1);
  });
