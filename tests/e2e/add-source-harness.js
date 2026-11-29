// End-to-end check of "Add a newspaper or site" and the left panel's "Import logins from browser…" link: the
// button's label; the dialog listing the free catalog for French (and for Arabic) before the paste field;
// adding a catalog entry adding the source and opening its page; pasting a fixture site's address doing the
// same; the logins link opening the import dialog. The fixture site is served through the news session, so
// nothing reaches the network. Hidden, against its own temporary userData; saves screenshots.
//
//   npm run build && npx electron tests/e2e/add-source-harness.js [outDir]

const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sleep, js, waitFor, screenshots, finish, chooseLang } = require("./fixtures");
const en = require("../../src/i18n/en.json");
const q = JSON.stringify;

const outDir = path.resolve(process.argv[process.argv.length - 1].endsWith(".js") ? path.join(os.tmpdir(), "readr-add-source") : process.argv[process.argv.length - 1]);
fs.mkdirSync(outDir, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-add-source-")));
process.env.READR_NO_SIDECAR = "1";
process.env.READR_HIDDEN = "1";
process.env.READR_SIDECAR_PORT = "18805"; // nothing listens: never a running Readr's real servers
process.env.READR_TTS_PORT = "18806";
process.env.READR_RADIO_BROWSER = "http://127.0.0.1:9";
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
app.dock?.hide();

const results = {};
const shot = screenshots(outDir);

const SITE = "https://journal-fixture.example/";
const SITE_NAME = "Le Journal du Port";
const SITE_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${SITE_NAME}</title>
<meta property="og:site_name" content="${SITE_NAME}">
<link rel="alternate" type="application/rss+xml" href="/rss.xml"></head><body><h1>${SITE_NAME}</h1></body></html>`;
const SITE_FEED = `<?xml version="1.0"?><rss version="2.0"><channel><title>${SITE_NAME}</title>
<item><title>Le port rouvre son marché aux poissons ce matin</title><link>${SITE}marche.html</link><description>Les pêcheurs sont revenus.</description></item></channel></rss>`;

/** The news session answers the fixture site; every other address is an empty 404. */
function serveFixtures(ses) {
  ses.protocol.handle("https", (req) => {
    if (req.url === SITE) return new Response(SITE_HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (req.url === `${SITE}rss.xml`) return new Response(SITE_FEED, { headers: { "content-type": "application/rss+xml; charset=utf-8" } });
    return new Response("not found", { status: 404 });
  });
}

const dialog = `document.querySelector("[data-add-source-dialog]")`;
const onSource = (name) => `document.querySelector("[data-page=source] [data-source-title]")?.textContent === ${q(name)}`;
const openDialog = async (win) => {
  await js(win, `document.querySelector("[data-add-source]").click()`);
  await waitFor(win, `${dialog} && ${dialog}.querySelector("[data-catalog-source]")`, "the add dialog with its catalog");
};

async function french(win) {
  const r = (results.french = {});
  // Home offers the same dialog from its own button, and the copy points at it rather than at a place.
  await waitFor(win, `document.querySelector("[data-add-source-button]")`, "Home's add button");
  r.homeButton = await js(win, `document.querySelector("[data-add-source-button]").textContent.trim() === ${q(en.sources.add)} && document.querySelector("[data-catalog]").textContent.includes(${q(en.findSources.intro)}) && ${q(en.findSources.intro)}.endsWith("use the button below.")`);
  await js(win, `document.querySelector("[data-add-source-button]").click()`);
  await waitFor(win, `${dialog}`, "the add dialog from Home");
  await js(win, `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await waitFor(win, `!${dialog}`, "the dialog from Home closed");
  await sleep(200);
  r.homeFocusReturns = await js(win, `document.activeElement === document.querySelector("[data-add-source-button]")`);
  r.label = await js(win, `document.querySelector("[data-add-source]")?.textContent.trim() === ${q(en.sources.add)}`);
  await openDialog(win);
  r.isDialog = await js(win, `${dialog}.getAttribute("role") === "dialog" && ${dialog}.getAttribute("aria-labelledby") !== null && ${dialog}.textContent.includes(${q(en.sources.add)})`);
  // The catalog for French only, and before the paste field.
  r.catalogFr = await js(win, `(() => { const ids = [...${dialog}.querySelectorAll("[data-catalog-source]")].map((e) => e.dataset.catalogSource); return ["france24-fr", "rfi-fr", "franceinfo"].every((i) => ids.includes(i)) && !ids.includes("aljazeera-ar"); })()`);
  r.catalogFirst = await js(win, `(() => { const c = ${dialog}.querySelector("[data-find-sources]"), p = ${dialog}.querySelector("[data-paste-address]"); return Boolean(c && p && (c.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING)); })()`);
  r.pasteSecond = await js(win, `${dialog}.querySelector("[data-paste-address]").textContent.includes(${q(en.sources.pasteHeading)})`);
  r.focusInside = await js(win, `${dialog}.contains(document.activeElement)`);
  await shot(win, "add-source-fr");

  // Adding an entry adds the source and opens its page; the dialog closes.
  await js(win, `${dialog}.querySelector("[data-catalog-source=france24-fr] button").click()`);
  await waitFor(win, onSource("France 24"), "France 24's page");
  await sleep(200);
  r.focusNotPulledBack = await js(win, `document.activeElement !== document.querySelector("[data-add-source]")`);
  r.catalogAddOpensPage = await js(win, `!${dialog} && Boolean(document.querySelector("[data-group=articles] [data-source-name='France 24']"))`);

  // The same entry, now added, opens its page from the dialog rather than being removed.
  await js(win, `document.querySelector("[data-nav=home]").click()`);
  await waitFor(win, `!document.querySelector("[data-page=source]")`, "Home");
  await openDialog(win);
  await js(win, `${dialog}.querySelector("[data-catalog-source=france24-fr] button").click()`);
  await waitFor(win, onSource("France 24") + ` && !${dialog}`, "France 24's page again");
  r.addedOpens = await js(win, `Boolean(document.querySelector("[data-group=articles] [data-source-name='France 24']"))`);

  // The paste path: an address, Find, confirm the name, Add.
  await openDialog(win);
  await js(win, `${dialog}.querySelector("[data-address]").focus()`);
  await win.webContents.insertText(SITE.replace("https://", ""));
  await js(win, `${dialog}.querySelector("[data-address-go]").click()`);
  await waitFor(win, `${dialog}.querySelector("[data-source-name-input]")`, "the site read", 30000);
  r.pasteReadsName = await js(win, `${dialog}.querySelector("[data-source-name-input]").value === ${q(SITE_NAME)} && ${dialog}.querySelector("[data-source-lang]").value === "fr"`);
  r.changeAddress = await js(win, `[...${dialog}.querySelectorAll("[data-paste-address] button")].some((b) => b.textContent === ${q(en.sources.changeAddress)})`);
  // Enter in the name field adds the source.
  await js(win, `${dialog}.querySelector("[data-source-name-input]").focus()`);
  win.webContents.focus();
  for (const type of ["rawKeyDown", "char", "keyUp"]) win.webContents.sendInputEvent({ type, keyCode: "Return" });
  await waitFor(win, onSource(SITE_NAME), `${SITE_NAME}'s page`);
  r.pasteAddOpensPage = await js(win, `!${dialog} && Boolean(document.querySelector("[data-group=articles] [data-source-name='${SITE_NAME}']"))`);

  // Escape closes the dialog and gives the focus back to the button.
  await js(win, `document.querySelector("[data-add-source]").click()`);
  await waitFor(win, dialog, "the add dialog");
  await js(win, `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await waitFor(win, `!${dialog}`, "the dialog closed by Escape");
  await sleep(200); // Radix hands the focus back a tick later
  r.escapeReturnsFocus = await js(win, `document.activeElement === document.querySelector("[data-add-source]")`);
}

async function importLogins(win) {
  const r = (results.importLogins = {});
  r.linkLabel = await js(win, `document.querySelector("aside [data-import-logins-link]")?.textContent.trim() === ${q(en.panel.importLogins)}`);
  await js(win, `document.querySelector("aside [data-import-logins-link]").click()`);
  await waitFor(win, `document.querySelector("[data-import-logins]")`, "the import dialog");
  r.opens = await js(win, `(() => { const d = document.querySelector("[data-import-logins]"); return d.getAttribute("role") === "dialog" && d.textContent.includes(${q(en.importLogins.title)}) && d.contains(document.activeElement); })()`);
  await js(win, `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await waitFor(win, `!document.querySelector("[data-import-logins]")`, "the import dialog closed by Escape");
  r.escapeCloses = true;
}

async function arabic(win) {
  const r = (results.arabic = {});
  await chooseLang(win, "ar"); // seeded with a station, so the menu offers it
  await waitFor(win, `document.querySelector("[data-add-source]")`, "the add button in Arabic");
  await openDialog(win);
  r.catalogAr = await js(win, `(() => { const ids = [...${dialog}.querySelectorAll("[data-catalog-source]")].map((e) => e.dataset.catalogSource); return ids.includes("aljazeera-ar") && !ids.includes("france24-fr"); })()`);
  // The chrome stays English and left to right; the entries keep their own direction.
  r.chromeLtr = await js(win, `getComputedStyle(${dialog}).direction === "ltr" && ${dialog}.querySelector("[data-catalog-source=aljazeera-ar] [dir=auto]") !== null`);
  await shot(win, "add-source-ar");
  await js(win, `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
}

async function run() {
  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  serveFixtures(session.fromPartition("persist:readr"));
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.setSize(1400, 900);
  win.showInactive();
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
  await waitFor(win, `document.querySelector("[data-add-source]")`, "the sidebar");
  await french(win);
  await importLogins(win);
  await arabic(win);
}

run()
  .then(() => finish(app, "ADD_SOURCE_RESULTS", results))
  .catch((err) => {
    console.log("ADD_SOURCE_FAILED " + err.message + " " + JSON.stringify(results));
    app.exit(1);
  });
