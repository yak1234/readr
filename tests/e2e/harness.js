// End-to-end smoke test: runs the real Electron app against a local article
// server and a stub translation server, drives the UI, and takes screenshots.
//
//   npm run build && xvfb-run -a npx electron --no-sandbox tests/e2e/harness.js <outDir>

const { app, BrowserWindow } = require("electron");
const { DatabaseSync } = require("node:sqlite");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { page, arabicPage, translations, sleep, js, waitFor, screenshots, finish, CURRENT_LANG, openLanguageMenu, chooseLang } = require("./fixtures");
/** The chrome's words: the checks pin these, so renamed copy is updated in one place. */
const en = require("../../src/i18n/en.json");
const q = JSON.stringify;

const outDir = path.resolve(process.argv[process.argv.length - 1].endsWith(".js") ? os.tmpdir() : process.argv[process.argv.length - 1]);
fs.mkdirSync(outDir, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-"));
app.setPath("userData", userData);
// Import-logins dialog: a fake yt-dlp writes a made-up cookie jar (the real browser is never read),
// the decision model stays off, and some sites already carry a cached label.
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), "readr-fake-"));
const fakeYtDlp = path.join(fakeDir, "yt-dlp");
const jarLines = [[".lemonde.fr", 3], ["abo.lemonde.fr", 1], [".deezer.com", 2], [".bnpparibas.net", 2], [".impots.gouv.fr", 1], [".unknown-shop.org", 1], ["accounts.google.com", 4], [".youtube.com", 3]]
  .flatMap(([d, n]) => Array.from({ length: n }, (_, i) => `${d}\tTRUE\t/\tTRUE\t0\tck${i}\tSECRETVALUE`));
fs.writeFileSync(path.join(fakeDir, "jar.txt"), "# Netscape HTTP Cookie File\n" + jarLines.join("\n") + "\n");
fs.writeFileSync(fakeYtDlp, `#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = "--cookies" ]; then cp "${fakeDir}/jar.txt" "$2"; fi; shift; done\n`, { mode: 0o755 });
process.env.READR_YTDLP = fakeYtDlp;
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
fs.mkdirSync(path.join(userData, "library"), { recursive: true });
fs.writeFileSync(path.join(userData, "library", "site-kinds.json"), JSON.stringify({
  "deezer.com": { probs: { media: 0.92, shopping: 0.05 } },
  "bnpparibas.net": { probs: { finance: 0.97 } },
  "impots.gouv.fr": { probs: { gov_health: 0.9, news: 0.05 } },
}));
// A library from before the database: one saved word whose article is gone. The upgrade turns it
// into a card and leaves the file exactly as it was.
const legacyVocab = path.join(userData, "library", "vocab.json");
fs.writeFileSync(legacyVocab, JSON.stringify([{ id: "legacy-1", word: "Archives", lemma: "archive", gloss: "archive", sentence: "Les archives sont ouvertes.", sentenceTranslation: "The archives are open.", articleUrl: "https://www.lemonde.fr/old/article.html", articleTitle: "Ancien", addedAt: "2025-06-01T08:00:00.000Z" }], null, 2));
const legacyVocabBytes = fs.readFileSync(legacyVocab);
const tmpJars = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("readr-cookies-")).length;
process.env.READR_NO_SIDECAR = "1";
process.env.READR_HIDDEN = "1";
process.env.READR_SIDECAR_PORT = "18765"; // stubs, not a running Readr's real servers
process.env.READR_TTS_PORT = "18766";
// The radio routes below are stubs on the sidecar port; the real server honours this
// variable the same way (an unreachable Radio Browser), so a run against it behaves alike.
process.env.READR_RADIO_BROWSER = "http://127.0.0.1:9";
app.dock?.hide();

/** The checks: each must end up exactly true (see fixtures.finish). */
const results = {};
/** What the stub servers were asked, for the checks to look at. */
const seen = { spoken: [], radioQueries: [], speakCalls: 0, selectionTranslations: [] };
/** Values the checks compared, printed for diagnosis only. */
const details = {};
let radioDown = true;
/** Switches for the selection-menu checks: a slow or missing dictionary, a translator that is down. */
const stubs = { phraseDelayMs: 0, dictionaryDown: false, phraseNotReady: false, translatorDown: false }; // the stub Radio Browser routes answer 503 until a check flips this

function serve(port, handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function startServers() {
  const site = await serve(0, async (req, res) => {
    if (req.url.includes("slow")) await sleep(4000); // a page that takes a while to open
    if (req.url.startsWith("/tone.wav")) {
      res.setHeader("content-type", "audio/wav");
      res.setHeader("access-control-allow-origin", "*");
      return res.end(toneWav);
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url.startsWith("/ar-article")) return res.end(arabicPage());
    res.end(page({ paywalled: req.url.includes("paywall") }));
  });
  const json = (res, body) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  };
  const readBody = (req) => new Promise((r) => {
    let d = "";
    req.on("data", (c) => (d += c));
    req.on("end", () => r(JSON.parse(d || "{}")));
  });
  await serve(18765, async (req, res) => {
    if (req.url === "/health") return json(res, { ok: true, translator: "stub", stanza: true, dictionary: true, message: "Ready" });
    const body = await readBody(req);
    if (req.url === "/translate" && (!body.src || !body.tgt || !Array.isArray(body.context))) { res.statusCode = 422; return res.end("{}"); }
    if (req.url === "/translate" && body.cache === false) {
      seen.selectionTranslations.push(body);
      if (stubs.translatorDown) {
        res.statusCode = 503;
        return json(res, { detail: "Models are still loading." });
      }
    }
    if (req.url === "/translate") return json(res, { translations: body.sentences.map((s) => translations[s] ?? `[EN] ${s}`) });
    if (req.url === "/lookup")
      return json(res, {
        word: body.word, lemma: "archive", pos: "NOUN", morph: { Gender: "Fem", Number: "Plur" }, ipa: "/aʁ.ʃiv/",
        senses: [{ pos: "noun", glosses: ["archive, record", "archives (place)"], tags: ["feminine"] }],
        mtGloss: "archives", dictionaryAvailable: true,
      });
    // Phrase snapping, like the real server for this one dictionary phrase: the selection unchanged otherwise.
    if (req.url === "/phrase") {
      if (stubs.phraseDelayMs) await sleep(stubs.phraseDelayMs);
      if (stubs.dictionaryDown) {
        res.statusCode = 503;
        return json(res, { detail: "Starting up." });
      }
      const at = body.sentence.indexOf("mis en cause");
      if (at >= 0 && body.start >= at && body.end <= at + 12) return json(res, { start: at, end: at + 12, form: "mettre en cause", definition: "to call into question", snapped: true, ready: true });
      // A first run still downloading: neither the dictionary nor the word analysis is there yet.
      return json(res, { start: body.start, end: body.end, form: body.sentence.slice(body.start, body.end), definition: "", snapped: false, ready: !stubs.phraseNotReady });
    }
    if (req.url.startsWith("/radio/")) {
      if (radioDown) {
        res.statusCode = 503;
        return json(res, { detail: "Radio Browser is unreachable." });
      }
      if (req.url.startsWith("/radio/countries")) return json(res, [{ code: "LB", name: "Lebanon", count: 12 }, { code: "FR", name: "France", count: 90 }]);
      if (req.url.startsWith("/radio/languages")) return json(res, [{ code: "ar", name: "Arabic", count: 300 }, { code: "fr", name: "French", count: 400 }]);
      if (req.url.startsWith("/radio/search")) {
        const q = new URL(req.url, "http://x").searchParams;
        seen.radioQueries.push(Object.fromEntries(q));
        const st = (id, name, tags) => ({ id, name, url: `http://127.0.0.1:9/${id}.mp3`, homepage: "", favicon: "", country: "Lebanon", countrycode: "LB", languages: ["ar"], tags, codec: "MP3", bitrate: 64, hls: false });
        return json(res, q.get("tag") === "news" ? [st("st-news", "صوت لبنان الأخبار", ["news"])] : [st("st-music", "إذاعة الشرق", ["music"]), st("st-news", "صوت لبنان الأخبار", ["news"])]);
      }
    }
    res.statusCode = 404;
    res.end();
  });
  // Stub Magpie voice server: 2.5 s of silence per sentence.
  const wav = (() => {
    const n = 55125, b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(22050, 24); b.writeUInt32LE(44100, 28);
    b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    return b;
  })();
  await serve(18766, async (req, res) => {
    if (req.url === "/health") return json(res, { ok: true, message: "Ready" });
    if (req.url === "/voices") return json(res, { voices: ["Aria", "Jason", "John", "Leo", "Sofia"], ready: true });
    if (req.url === "/speak") {
      const body = await readBody(req);
      // Like the real server while it loads: refuse the first two requests.
      seen.speakCalls++;
      if (seen.speakCalls <= 2) {
        res.statusCode = 503;
        return json(res, { detail: "Loading the Magpie voice…" });
      }
      seen.spoken.push(body.text);
      res.setHeader("content-type", "audio/wav");
      return res.end(wav);
    }
    res.statusCode = 404;
    res.end();
  });
  return `http://127.0.0.1:${site.address().port}`;
}

const shot = screenshots(outDir);

/** Three minutes of a quiet low tone (8 kHz mono WAV): a stand-in radio stream that plays without the network. */
const toneWav = (() => {
  const rate = 8000, n = rate * 180, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(1500 * Math.sin((2 * Math.PI * 110 * i) / rate)), 44 + i * 2);
  return b;
})();

/** The chrome is English everywhere: main and the side panels with their content taken out (anything with its
 * own lang or direction, titles, the article body) hold no French or Arabic chrome; nav labels no Arabic. */
const CHROME_ENGLISH = `(() => {
  const chromeText = (root) => {
    const c = root.cloneNode(true);
    c.querySelectorAll("[lang], [dir=auto], [dir=rtl], [data-story-title], [data-article-content], .readr-body, h1, select, input, [data-language-menu]").forEach((e) => e.remove());
    return c.textContent;
  };
  const text = [...document.querySelectorAll("main, aside")].map(chromeText).join("\\n");
  const navArabic = [...document.querySelectorAll("nav [data-nav]:not([data-nav^='feed:'])")].some((b) => /\\p{Script=Arabic}/u.test(b.textContent));
  const french = text.match(/Accueil|Ajouter|En direct|En pause|min de lecture|Par /);
  return french ? "French chrome: " + french[0] : navArabic ? "Arabic in a nav label" : true;
})()`;
/** Where the chrome was checked, and whether it was English there. */
const chromeEnglish = {};
const checkChrome = async (win, where) => (chromeEnglish[where] = await js(win, CHROME_ENGLISH));
/** The French cards at the end, A to Z: the upgraded saved word (which the popup's Add joins), the floating
 * window's Save ("journaux"), and the selection menu's three. */
const EXPECTED_CARD_FORMS = ["archive", "historiens", "journaux", "mettre en cause", "ministère"];

const openUrlViaUi = (url) => `(() => {
  const add = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Add article");
  add.click();
  return new Promise((r) => setTimeout(() => {
    const input = document.querySelector("input[placeholder^='Paste']");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(url)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.form.requestSubmit();
    r(true);
  }, 100));
})()`;

async function run() {
  const base = await startServers();
  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0); // rendered (screenshots work) but invisible and click-through
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  await sleep(1000); // first paint, before any screenshot
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
  await sleep(500);

  // 0. Home is the start page; the language switch picks what the sidebar and Home show.
  await waitFor(win, `document.body.innerText.includes(${q(en.nav.home)}) && document.querySelector("[data-catalog]")?.innerText.includes(${q(en.findSources.add)})`, "home page with catalogue");
  results.home = true;
  // Going to the page already showing adds nothing to the history: Back stays greyed out.
  await js(win, `document.querySelector("[data-nav=home]").click()`);
  await sleep(300);
  results.samePageNoEntry = await js(win, `document.querySelector("[data-nav-back]")?.disabled === true`);
  // The language switch shows one language at a time: French first, with Arabic (a seeded station) beside it.
  const lists = `document.querySelector("[data-lang-lists]")`;
  const pressed = CURRENT_LANG;
  // The language menu (title bar, right) replaces the sidebar's tabs: native names, the current one checked, Add a language last.
  results.noLanguageTabs = await js(win, `!document.querySelector("[data-language-switch], aside [data-lang], aside [data-lang-add]")`);
  await openLanguageMenu(win);
  results.switchLanguages = await js(win, `(() => { const m = document.querySelector("[role=menu]"); const items = [...m.querySelectorAll("[role=menuitemradio], [data-lang-add]")]; const t = m.textContent; const checked = [...m.querySelectorAll("[role=menuitemradio][aria-checked=true]")].map((b) => b.dataset.lang).join(); return t.includes("Français") && t.includes("العربية") && checked === "fr" && items.at(-1)?.hasAttribute("data-lang-add") && getComputedStyle(m).direction === "ltr" && m.querySelector("[data-lang=ar] [dir=rtl]") !== null; })()`);
  await shot(win, "0-language-menu");
  // Keyboard: arrows move, Escape closes and the focus goes back to the trigger.
  await js(win, `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))`);
  await js(win, `document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await waitFor(win, `!document.querySelector("[role=menu]")`, "menu closed by Escape");
  results.menuFocusReturns = await js(win, `document.activeElement === document.querySelector("[data-language-menu]")`);
  results.noDrawers = await js(win, `!document.querySelector("[data-drawer]")`);
  results.frenchLists = await js(win, `(() => { const d = ${lists}?.textContent ?? ""; return ["Le Monde", "Courrier International", ${q(en.sources.add)}, "franceinfo", ${q(en.sidebar.findStations)}].every((t) => d.includes(t)) && !d.includes("Le Figaro") && !d.includes("مونت") && ${lists}.getAttribute("dir") === "ltr"; })()`);
  results.liveGroup = await js(win, `Boolean(document.querySelector("[data-group=live]")) && !document.querySelector("[data-group=videos]")`);
  // The Home hint names French sources, joined in English ("Le Monde and Courrier International").
  results.frenchHint = await js(win, `(() => { const h = document.querySelector("[data-home-hint]")?.textContent.replace(/[\u2068\u2069]/g, "") ?? ""; return h.startsWith("Pick a story from ") && h.includes("Le Monde") && h.includes("Courrier International") && h.includes(" and ") && !h.includes("الجزيرة"); })()`);
  results.homeOnlyFrench = await js(win, `JSON.stringify([...document.querySelectorAll("[data-home-lang]")].map((s) => s.dataset.homeLang)) === '["fr"]'`);
  results.groupsInOrder = await js(win, `(() => { const a = document.querySelector("[data-group=articles]"), v = document.querySelector("[data-group=live]"); return Boolean(a && v && (a.compareDocumentPosition(v) & Node.DOCUMENT_POSITION_FOLLOWING)); })()`);
  await checkChrome(win, "french home");
  await shot(win, "0-sidebar-fr");

  // The left panel hides completely, from its own icon in the title bar (or with the shortcut); the icon stays.
  const sidebarWidth = `(document.querySelector("[data-sidebar]")?.getBoundingClientRect().width ?? 0)`;
  const stored = `JSON.parse(localStorage.getItem("readr.settings.v1")).sidebarHidden`;
  const key = (init) => js(win, `window.dispatchEvent(new KeyboardEvent("keydown", ${JSON.stringify({ key: "\\", metaKey: true, bubbles: true, ...init })}))`);
  results.panelShownAtFirst = await js(win, `${sidebarWidth} > 100 && document.querySelector("[data-sidebar-toggle]")?.getAttribute("aria-pressed") === "true"`);
  await js(win, `document.querySelector("[data-sidebar-toggle]").click()`);
  await waitFor(win, `${sidebarWidth} === 0`, "left panel hidden");
  await sleep(300);
  results.panelHidden = await js(win, `${sidebarWidth} === 0 && getComputedStyle(document.querySelector("[data-sidebar-toggle]")).display !== "none" && document.querySelector("[data-sidebar-toggle]").getBoundingClientRect().width > 0`);
  results.panelHiddenSaved = await js(win, `${stored} === true`);
  // Back and Forward stay clear of the window's own buttons, beside the toggle.
  results.titleBarLeftClear = await js(win, `(() => { const t = document.querySelector("[data-sidebar-toggle]").getBoundingClientRect(); const b = document.querySelector("[data-nav-back]").getBoundingClientRect(); return t.left >= 70 && b.left >= t.right; })()`);
  // Hidden: the tooltip names the shortcut and a dot says cards are due (the Review badge counts them in the panel).
  results.panelTooltipShortcut = await js(win, `(() => { const t = document.querySelector("[data-sidebar-toggle]").title; return t.startsWith("Show the left panel (") && t.endsWith("\\\\)"); })()`);
  results.panelDueDot = await js(win, `Boolean(document.querySelector("[data-sidebar-toggle] [data-due-dot]"))`);
  results.menuStillThere = await js(win, `Boolean(document.querySelector("[data-language-menu]"))`);
  await shot(win, "0-panel-hidden");
  await js(win, `document.querySelector("[data-sidebar-toggle]").click()`);
  await waitFor(win, `${sidebarWidth} > 100`, "left panel back");
  results.panelShown = await js(win, `${stored} === false && Boolean(document.querySelector("[data-nav=home]")) && !document.querySelector("[data-due-dot]") && document.querySelector("[data-sidebar-toggle]").title.startsWith("Hide the left panel (")`);
  await key();
  await waitFor(win, `${sidebarWidth} === 0`, "shortcut hides the panel");
  await key();
  await waitFor(win, `${sidebarWidth} > 100`, "shortcut shows the panel");
  results.panelShortcut = true;
  // The shortcut belongs to a text field while typing in one.
  await js(win, `(() => { const i = document.createElement("input"); i.id = "tmp-field"; document.body.append(i); i.focus(); i.dispatchEvent(new KeyboardEvent("keydown", { key: "\\\\", metaKey: true, bubbles: true })); })()`);
  results.panelShortcutNotWhileTyping = await js(win, `${sidebarWidth} > 100`);
  await js(win, `document.getElementById("tmp-field").remove()`);
  // Hidden stays hidden across a restart of the window, and the dropdown still works with no panel.
  await js(win, `document.querySelector("[data-sidebar-toggle]").click()`);
  await waitFor(win, `${sidebarWidth} === 0`, "hidden before reload");
  win.webContents.reload();
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  await waitFor(win, `document.querySelector("[data-language-menu]")`, "window back");
  results.panelHiddenRemembered = await js(win, `${sidebarWidth} === 0`);
  await chooseLang(win, "ar");
  results.arabicWithPanelHidden = await js(win, `${sidebarWidth} === 0 && Boolean(document.querySelector("[data-home-lang=ar]"))`);
  await chooseLang(win, "fr");
  await js(win, `document.querySelector("[data-sidebar-toggle]").click()`);
  await waitFor(win, `${sidebarWidth} > 100`, "panel restored");

  // Arabic: its sources and stations replace the French ones; Home follows. The chrome stays English and left to
  // right; only Arabic names run right to left. The choice sticks.
  await chooseLang(win, "ar");
  await waitFor(win, `${pressed} === "ar" && document.querySelector("[data-home-lang=ar]")`, "Arabic selected");
  results.arabicLists = await js(win, `(() => { const d = ${lists}.textContent; return d.includes("مونت") && d.includes(${q(en.sources.add)}) && !d.includes("Le Monde") && !d.includes("franceinfo") && !d.includes("Courrier"); })()`);
  // Arabic mode: the sidebar runs left to right, its copy in English; an Arabic station name runs right to left.
  results.arabicChromeLtr = await js(win, `(() => {
    const aside = document.querySelector("aside");
    const ltr = (el) => getComputedStyle(el).direction === "ltr";
    const arabicName = [...document.querySelectorAll("[data-group=live] span[dir=auto]")].find((s) => /\\p{Script=Arabic}/u.test(s.textContent));
    return ltr(aside) && ltr(${lists}) && ltr(document.querySelector("[data-nav=home]")) && document.querySelector("[data-nav=home]").textContent.includes(${q(en.nav.home)})
      && Boolean(arabicName) && getComputedStyle(arabicName).direction === "rtl" && !/\\p{Script=Arabic}/u.test(document.querySelector("nav").textContent);
  })()`);
  results.homeOnlyArabic = await js(win, `JSON.stringify([...document.querySelectorAll("[data-home-lang]")].map((s) => s.dataset.homeLang)) === '["ar"]'`);
  // No Arabic sources yet: Home offers the Arabic catalogue, in English, not French copy.
  results.arabicFindSources = await js(win, `(() => { const f = document.querySelector("[data-find-sources=ar]"); return Boolean(f) && f.textContent.replace(/[\u2068\u2069]/g, "").includes("Find sources for العربية") && getComputedStyle(f).direction === "ltr" && !document.querySelector("main").innerText.includes("Courrier") && !document.querySelector("main").innerText.includes("Le Monde"); })()`);
  results.langSaved = await js(win, `JSON.parse(localStorage.getItem("readr.settings.v1")).currentLang === "ar"`);
  // A free Arabic source from the catalogue lands in the Arabic sidebar.
  await waitFor(win, `[...document.querySelectorAll("[data-catalog] button")].some((b) => b.title === "Add")`, "Arabic catalogue");
  await js(win, `[...document.querySelectorAll("[data-catalog] button")].find((b) => b.title === "Add").click()`);
  await waitFor(win, `${lists}.textContent.includes("الجزيرة") || ${lists}.textContent.includes("فرانس") || ${lists}.textContent.includes("بي بي سي")`, "Arabic source in sidebar");
  // With an Arabic source: the Home hint names it, the front page runs right to left, the source's name in the sidebar too.
  await waitFor(win, `document.querySelector("[data-home-hint]") && document.querySelector("[data-home-lang=ar]")?.getAttribute("dir") === "rtl"`, "Arabic front page");
  results.arabicHint = await js(win, `(() => { const h = document.querySelector("[data-home-hint]").textContent; return h.includes("الجزيرة") && !h.includes("Le Monde") && !h.includes("Courrier"); })()`);
  results.arabicTitleRtl = await js(win, `(() => { const s = [...document.querySelectorAll("[data-group=articles] [dir=auto]")].find((b) => /\\p{Script=Arabic}/u.test(b.textContent)); return Boolean(s) && getComputedStyle(s).direction === "rtl" && getComputedStyle(document.querySelector("[data-lang-lists]")).direction === "ltr"; })()`);
  await shot(win, "0-sidebar-ar");
  await checkChrome(win, "arabic home");
  await shot(win, "0-home-ar");
  await chooseLang(win, "fr");
  await waitFor(win, `${pressed} === "fr"`, "French again");
  // The "+" opens a language picker; a language with nothing in it shows empty lists to add to.
  await openLanguageMenu(win);
  await js(win, `document.querySelector("[role=menu] [data-lang-add]").click()`);
  await waitFor(win, `document.querySelector("[data-lang-option=de]")`, "language picker");
  results.pickerListsOthers = await js(win, `Boolean(document.querySelector("[data-lang-option=de]")) && !document.querySelector("[data-lang-option=fr]") && !document.querySelector("[data-lang-option=ar]")`);
  await js(win, `document.querySelector("[data-lang-option=de]").click()`);
  await waitFor(win, `!document.querySelector("[role=menu]") && ${pressed} === "de"`, "German picked");
  // A few pins stay literal English, so a wrong en.json can't pass by agreeing with itself.
  results.emptyLanguage = await js(win, `(() => { const d = ${lists}.textContent; return d.includes("Add a newspaper or site") && d.includes(${q(en.sidebar.findStations)}) && !d.includes("Le Monde") && !d.includes("franceinfo"); })()`);
  // A language with no sources shows "Find sources for Deutsch", never another language's copy.
  results.emptyHome = await js(win, `(() => { const f = document.querySelector("[data-home-lang=de] [data-find-sources=de]"); return Boolean(f) && f.textContent.replace(/[\u2068\u2069]/g, "").includes("Find sources for Deutsch") && !document.querySelector("[data-home-hint]") && !document.body.innerText.includes("Le Monde or"); })()`);
  await checkChrome(win, "zero-source home");
  await shot(win, "0-home-de");
  await chooseLang(win, "ar");
  await waitFor(win, `${pressed} === "ar"`, "Arabic for reload");
  // Remembered across a restart of the window.
  win.webContents.reload();
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  await waitFor(win, `${pressed} === "ar"`, "Arabic remembered");
  results.langRemembered = true;
  await chooseLang(win, "fr");
  await waitFor(win, `${pressed} === "fr"`, "French restored");
  await shot(win, "0-home");

  // 0b. Clicking a source opens its page; its Sections control opens the section picker: defaults ticked,
  // pick one more, Done.
  const lemondeDrawer = `document.querySelector("[data-group=articles]")`;
  await js(win, `${lemondeDrawer}.querySelector("[data-source-name='Le Monde']").click()`);
  await waitFor(win, `document.querySelector("[data-page=source] [data-source-title]")?.textContent === "Le Monde"`, "Le Monde's page");
  results.sourceOpensPage = true;
  await js(win, `document.querySelector("[data-source-sections]").click()`);
  await waitFor(win, `document.querySelector("[data-section-picker]")?.querySelectorAll("[data-section]").length > 5`, "section picker");
  const ticks = `[...document.querySelectorAll("[data-section-picker] [data-section]")].filter((b) => b.getAttribute("aria-checked") === "true").map((b) => b.dataset.section)`;
  results.pickerDefaults = await js(win, `JSON.stringify(${ticks}) === JSON.stringify(["lemonde-une", "lemonde-international"])`);
  results.pickerNames = await js(win, `(() => { const t = document.querySelector("[data-section-picker]").innerText; return ["Le Monde", "Politique", "Économie", "Culture", "Sport", "Idées", "Sciences", "Done"].every((n) => t.includes(n)); })()`);
  await js(win, `document.querySelector("[data-section-picker] [data-section='lemonde-politique']").click()`);
  await sleep(200);
  await shot(win, "0b-section-picker");
  await js(win, `[...document.querySelectorAll("[data-section-picker] button")].find((b) => b.textContent.trim() === "Done").click()`);
  await waitFor(win, `!document.querySelector("[data-section-picker]") && document.querySelector("[data-group=articles]").textContent.includes("Politique")`, "followed section in sidebar");
  results.pickerFollowed = await js(win, `window.readr.feeds().then((f) => JSON.stringify(f.filter((x) => x.source === "Le Monde").map((x) => x.id)) === JSON.stringify(["lemonde-une", "lemonde-international", "lemonde-politique"]) && f.some((x) => x.id === "courrier-all"))`);
  results.pickerPersisted = await js(win, `window.readr.sourceSections("lemonde").then((r) => r.followed.length === 3)`);
  // An empty choice is respected and the source stays listed so it can be reopened.
  await js(win, `window.readr.followSections("lemonde", [])`);
  results.pickerEmptyRespected = await js(win, `window.readr.feeds().then((f) => !f.some((x) => x.source === "Le Monde"))`);
  await js(win, `window.readr.followSections("lemonde", ["lemonde-une", "lemonde-international"])`);

  // 1. Paywalled page shows the sign-in notice.
  await js(win, openUrlViaUi(`${base}/paywall.html`));
  await waitFor(win, `document.body.innerText.includes("You don't seem to be signed in")`, "paywall notice");
  results.paywallNotice = true;
  await shot(win, "1-paywall");

  // 2. Full article: extraction, sentence split, "Lire aussi" removed.
  await js(win, openUrlViaUi(`${base}/article.html`));
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "article title");
  results.sentences = (await js(win, `document.querySelectorAll(".readr-sentence").length`)) === 9;
  results.lireAussiRemoved = !(await js(win, `document.body.innerText.includes("Lire aussi")`));
  results.navRemoved = !(await js(win, `document.body.innerText.includes("Les plus lus")`));

  // 3. Interlinear translations arrive from the sidecar.
  await waitFor(win, `document.body.innerText.includes("The newspapers of the time mixed French and Arabic.")`, "interlinear translation");
  results.interlinear = true;
  await checkChrome(win, "french article");
  await shot(win, "2-interlinear");
  // The title bar never overlaps: with an article open the right controls (Listen, language, dark mode, Aa) keep
  // their room and the view tabs yield, at the usual window width and a narrow one.
  const titleClear = `(() => { const a = document.querySelector("[data-view-tabs]").getBoundingClientRect(), b = document.querySelector("[data-title-right]").getBoundingClientRect(), l = document.querySelector("[data-nav-back]").getBoundingClientRect(); const bar = document.querySelector("[data-title-right]").parentElement.getBoundingClientRect(); return a.right <= b.left + 0.5 && l.right <= a.left + 0.5 && b.right <= bar.right + 0.5 && a.width > 0; })()`;
  results.titleBarClear = await js(win, titleClear);
  const [cw, ch] = win.getContentSize();
  win.setContentSize(900, ch);
  await sleep(500);
  results.titleBarClearNarrow = await js(win, titleClear);
  await shot(win, "2-title-bar-narrow");
  win.setContentSize(cw, ch);
  await sleep(500);

  // 3b. Listen reads sentence by sentence with the Magpie voice server. Starting from the top, the page stays
  // at the title while the first sentence is spoken (a short window puts that sentence below the middle).
  win.setContentSize(cw, 560);
  await sleep(400);
  await js(win, `(() => { const m = document.querySelector("main"); m.scrollTop = 0; window.__firstSentenceTop = 0;
    const first = document.querySelector("[data-key]");
    m.addEventListener("scroll", () => { if (first.matches("[data-active]")) window.__firstSentenceTop = Math.max(window.__firstSentenceTop, m.scrollTop); }); })()`);
  await js(win, `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Listen").click()`);
  await waitFor(win, `document.body.textContent.includes("Now reading") && /· ([2-9]|\\d\\d)\\/\\d+/.test(document.body.textContent)`, "reading past the first sentence", 15000);
  results.listen = seen.spoken.length >= 2;
  results.listenStartsAtTitle = (await js(win, `window.__firstSentenceTop`)) === 0;
  win.setContentSize(cw, ch);
  await sleep(300);

  // Clicking the bar title goes back to what is being read: from Home, the article shows at the spoken sentence, and reading carries on.
  await js(win, `[...document.querySelectorAll("nav button")].find((b) => b.textContent.includes("Home")).click()`);
  await waitFor(win, `document.querySelector("[data-home-lang]")`, "Home while reading");
  results.barOnHome = await js(win, `Boolean(document.querySelector("[data-reader-bar]"))`);
  results.barTitleIsButton = await js(win, `document.querySelector("[data-reader-title]")?.closest("button")?.matches("[data-reader-goto]") && document.querySelector("[data-reader-source]")?.closest("button") === document.querySelector("[data-reader-goto]")`);
  await js(win, `document.querySelector("[data-reader-title]").click()`);
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées") && document.querySelector("[data-active]")`, "back at the article");
  await sleep(300);
  results.goBackShowsArticle = await js(win, `!document.querySelector("[data-home-lang]") && Boolean(document.querySelector("[data-reader-bar]"))`);
  results.goBackActiveVisible = await js(win, `(() => { const a = document.querySelector("[data-active]").getBoundingClientRect(), m = document.querySelector("main").getBoundingClientRect(); return a.top >= m.top - 1 && a.bottom <= m.bottom + 1; })()`);
  const spokenAtGoBack = seen.spoken.length;
  await js(win, `window.__readrRenders = {}`);
  await sleep(3500);
  results.goBackReadingContinues = seen.spoken.length > spokenAtGoBack && (await js(win, `document.querySelector("[data-reader-toggle]")?.title === "Pause"`));
  // Sentence after sentence, the window around the page stays put: only what shows the reading redraws.
  details.rendersWhileReading = await js(win, `({ ...window.__readrRenders })`);
  results.shellQuietWhileReading = !details.rendersWhileReading.AppShell;

  await floatingReadAloudChecks(win);

  // Opening another article stops reading: no more sentences are requested.
  await js(win, openUrlViaUi(`${base}/article.html?other`));
  await sleep(1500);
  const before = seen.spoken.length;
  await sleep(2500);
  results.stopsOnSwitch = seen.spoken.length === before && !(await js(win, `document.body.textContent.includes("Now reading")`));
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "article again");
  await neverBothChecks(win, base);

  // 4. Word popup.
  await js(win, `[...document.querySelectorAll(".readr-word")].find((w) => w.textContent === "archives").click()`);
  await waitFor(win, `document.querySelector("[role=dialog]")?.innerText.includes("archive, record")`, "dictionary popup");
  results.popup = true;
  await shot(win, "3-popup");
  await js(win, `document.querySelector("[role=dialog] button[title='Add to flashcards']").click()`);
  await sleep(300);
  await js(win, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  await selectionMenuChecks(win, userData);

  // 5. Bilingual and dark mode.
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "3" }))`);
  await waitFor(win, `document.body.textContent.includes("Français") && document.body.textContent.includes("English")`, "bilingual headers");
  results.bilingual = true;
  await shot(win, "4-bilingual");
  await js(win, `document.querySelector("button[title='Dark mode']").click()`);
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "1" }))`);
  await sleep(400);
  await shot(win, "5-original-dark");

  // 6. Library and cards persisted (in the database; the old saved word was upgraded into a card).
  results.libraryReady = await js(win, `window.readr.libraryState("").then((s) => s.library === "ready")`);
  results.databaseCreated = fs.existsSync(path.join(userData, "readr.db"));
  results.legacyWordUpgraded = await js(win, `window.readr.cardsList("fr").then((l) => l.find((c) => c.form === "archive")).then((c) => c && window.readr.cardsExamples(c.id)).then((ex) => Boolean(ex?.some((e) => e.id === "legacy-1" && e.sentence === "Les archives sont ouvertes.")))`);
  results.legacyFileUntouched = fs.readFileSync(legacyVocab).equals(legacyVocabBytes);
  details.cardForms = await js(win, `window.readr.cardsList("fr").then((l) => l.map((c) => c.form).sort())`);
  results.cardsSaved = JSON.stringify(details.cardForms) === JSON.stringify(EXPECTED_CARD_FORMS);
  results.librarySaved = (await js(win, `window.readr.library().then((l) => l.length)`)) === 1;
  // The title and the nine sentences, in English.
  results.translationsPersisted = (await js(win, `window.readr.library().then((l) => window.readr.getArticle(l[0].id)).then((a) => Object.keys(a.translationsTo?.en ?? {}).length)`)) === 10;

  await importLoginsChecks(win);
  await radioFinderChecks(win);
  await arabicArticleChecks(win, base);
  await navigationChecks(win, base);
  await historyHygieneChecks(win, base);
  await tvBackChecks(win, base);
  await deleteWhileReadingChecks(win, base);
  results.chromeEnglish = chromeEnglish;
}

// Highlight → right-click. "cause" selected inside "mis en cause" snaps to the dictionary phrase: Add to
// flashcards makes one card for its dictionary form with this sentence as an article example (its
// translation filled in afterwards), and Translate shows the phrase translated in its sentence. Then:
// a right-click that selects a word as the menu opens, a selection across sentences (Translate only),
// a dictionary that is down (no card), and a translator that is down (a card without translation).
async function selectionMenuChecks(win, userData) {
  const r = (details.selection = {});
  const menu = require("../../dist-electron/electron/selection-menu.js"); // the instance main.js uses
  const fail = (what) => {
    throw new Error(`selection menu: ${what} ${JSON.stringify(r)}`);
  };
  const sentence = "En 2024, le ministère avait été mis en cause par plusieurs historiens.";
  // The menu comes from electron-context-menu, an ES module the CommonJS main process imports at runtime.
  r.menuAttached = win.webContents.listenerCount("context-menu") > 0;
  if (!r.menuAttached) fail("electron-context-menu never attached");
  /** Selects `word` in the last paragraph's sentence (with the space before it, which is trimmed off). */
  const selectWord = (word) => js(win, `(() => {
    const el = [...document.querySelectorAll("[data-sentence-key]")].find((e) => e.textContent.includes("mis en cause"));
    const w = [...el.querySelectorAll(".readr-word")].find((x) => x.textContent === ${JSON.stringify(word)});
    w.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.setStart(w.previousSibling, w.previousSibling.length - 1);
    range.setEnd(w.firstChild, w.firstChild.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return getSelection().toString();
  })()`);
  const popup = (q) => js(win, `document.querySelector(${JSON.stringify(q)})?.textContent ?? null`);
  const escape = () => js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  const cardsNamed = (form) => js(win, `window.readr.cardsList("fr").then((l) => l.filter((c) => c.form === ${JSON.stringify(form)}))`);
  const enabledOf = (items) => items.filter((i) => i.label).map((i) => [i.label, i.enabled]);

  // 1. Add to flashcards on " cause": the popup says so at once; the translation fills the card afterwards.
  r.selected = await selectWord("cause");
  await sleep(300);
  win.webContents.send("menu:add-card");
  await waitFor(win, `document.querySelector("[data-selection-popup=add-card][data-stage=done]")`, "card added");
  await waitFor(win, `document.querySelector("[data-selection-translation]")?.textContent`, "card translation");
  r.addedNote = await popup("[data-selection-added]");
  r.snappedShown = await popup("[data-selection-text]");
  r.highlight = await js(win, `CSS.highlights.get("readr-snap")?.size === 1 && [...CSS.highlights.get("readr-snap")][0].toString()`);
  r.highlightColour = await js(win, `getComputedStyle(document.documentElement).getPropertyValue("--readr-snap").trim()`);
  const db = new DatabaseSync(path.join(userData, "readr.db"), { readOnly: true });
  r.cards = db.prepare("select c.form, c.lang, c.translation, c.definition, e.sentence, e.source_kind, e.source_title, e.source_url, e.span_start, e.span_end from cards c join card_examples e on e.card_id = c.id where c.form_key = 'mettre en cause'").all().map((x) => ({ ...x }));
  db.close();
  const card = r.cards[0];
  if (r.cards.length !== 1 || card.form !== "mettre en cause" || card.lang !== "fr") fail("one card for mettre en cause");
  if (card.source_kind !== "article" || card.sentence !== sentence || !card.source_url.includes("article.html") || card.source_title !== "Les archives oubliées de la presse algérienne") fail("an article example");
  if (sentence.slice(card.span_start, card.span_end) !== "mis en cause") fail("the example's span is the phrase");
  if (card.translation !== "to call into question" || card.definition !== "to call into question") fail("the card's back");
  if (r.addedNote !== "Added to your cards" || r.snappedShown !== "mis en cause" || r.highlight !== "mis en cause" || !r.highlightColour) fail("the popup");
  r.translatedInContext = seen.selectionTranslations?.every((b) => JSON.stringify(b.context) === JSON.stringify([[sentence]]));
  if (!r.translatedInContext) fail("translation context");
  await escape();
  r.highlightCleared = await js(win, `!CSS.highlights.has("readr-snap") && !document.querySelector("[data-selection-popup]")`);

  // 2. Translate the same phrase: the popup the reader sees.
  await selectWord("cause");
  await sleep(300);
  win.webContents.send("menu:translate");
  await waitFor(win, `document.querySelector("[data-selection-popup=translate][data-stage=done]")`, "selection translated");
  r.translation = await popup("[data-selection-translation]");
  r.form = await popup("[data-selection-form]");
  if (r.translation !== "called into question" || r.form !== "from mettre en cause") fail("Translate");
  await shot(win, "6-selection-translate");
  await escape();
  if ((await cardsNamed("mettre en cause")).length !== 1) fail("Translate adds no card");

  // 3. A right-click that selects a word as the menu opens: the renderer hasn't reported it yet, the menu
  // is built from its own text, and the action checks the selection itself. The popup shows at once.
  await js(win, `getSelection().removeAllRanges()`);
  await sleep(300);
  stubs.phraseDelayMs = 1500;
  const text = await selectWord("historiens");
  const items = menu.itemsFor(win.webContents, text);
  r.freshItems = enabledOf(items);
  if (JSON.stringify(r.freshItems) !== JSON.stringify([["Translate", true], ["Add to flashcards", true]])) fail("fresh selection enables both items");
  items.find((i) => i.id === "readr-add-card").click();
  await waitFor(win, `document.querySelector("[data-selection-popup=add-card][data-stage=working]")`, "working at once", 1000);
  stubs.phraseDelayMs = 0;
  await waitFor(win, `document.querySelector("[data-selection-popup=add-card][data-stage=done]")`, "fresh selection added");
  if ((await cardsNamed("historiens")).length !== 1) fail("a card from a fresh selection");
  await escape();

  // 4. Across two sentences: Translate only, with both sentences as context; Add says why not.
  const [s0, s1] = ["À Alger, les archives de la presse coloniale racontent une histoire que les manuels scolaires ont longtemps simplifiée.", "M. Benali, conservateur à la Bibliothèque nationale, consacre ses journées à les numériser."];
  const across = await js(win, `(() => {
    const words = [...document.querySelectorAll(".readr-word")];
    const a = words.find((w) => w.textContent === "simplifiée"), b = words.find((w) => w.textContent === "Benali");
    a.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.setStart(a.firstChild, 0);
    range.setEnd(b.firstChild, b.firstChild.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return getSelection().toString();
  })()`);
  await sleep(300);
  r.acrossItems = enabledOf(menu.itemsFor(win.webContents, across));
  if (JSON.stringify(r.acrossItems) !== JSON.stringify([["Translate", true], ["Add to flashcards", false]])) fail("Translate only across sentences");
  menu.itemsFor(win.webContents, across).find((i) => i.id === "readr-translate").click();
  await waitFor(win, `document.querySelector("[data-selection-popup=translate][data-stage=done]")`, "translated across sentences");
  r.acrossTranslation = await popup("[data-selection-translation]");
  r.acrossContext = seen.selectionTranslations.at(-1).context;
  if (r.acrossTranslation !== "[EN] simplifiée. M. Benali" || JSON.stringify(r.acrossContext) !== JSON.stringify([[`${s0} ${s1}`]])) fail("Translate across sentences");
  await escape();
  await js(win, `(() => { const words = [...document.querySelectorAll(".readr-word")]; const range = document.createRange(); range.setStart(words.find((w) => w.textContent === "simplifiée").firstChild, 0); range.setEnd(words.find((w) => w.textContent === "Benali").firstChild, 6); getSelection().removeAllRanges(); getSelection().addRange(range); })()`);
  win.webContents.send("menu:add-card");
  await waitFor(win, `document.querySelector("[data-selection-popup=add-card][data-stage=notice]")`, "add across sentences refused");
  r.acrossAddNotice = await popup("[data-selection-notice]");
  if (r.acrossAddNotice !== "Select words within one sentence to add a card") fail("Add across sentences");
  await escape();

  // 5. The dictionary is down: no card keyed on the text as selected.
  stubs.dictionaryDown = true;
  await selectWord("plusieurs");
  await sleep(300);
  win.webContents.send("menu:add-card");
  await waitFor(win, `document.querySelector("[data-selection-popup=add-card][data-stage=notice]")`, "dictionary down");
  r.dictionaryDownNotice = await popup("[data-selection-notice]");
  stubs.dictionaryDown = false;
  if (r.dictionaryDownNotice !== "The dictionary isn't ready yet. Try again in a moment." || (await cardsNamed("plusieurs")).length) fail("dictionary down");
  await escape();

  // 5b. The server answers, but without a dictionary or an analysis yet (first-run downloads): no card keyed on the text as selected.
  stubs.phraseNotReady = true;
  await selectWord("plusieurs");
  await sleep(300);
  win.webContents.send("menu:add-card");
  await waitFor(win, `document.querySelector("[data-selection-popup=add-card][data-stage=notice]")`, "dictionary not ready");
  r.notReadyNotice = await popup("[data-selection-notice]");
  stubs.phraseNotReady = false;
  if (r.notReadyNotice !== "The dictionary isn't ready yet. Try again in a moment." || (await cardsNamed("plusieurs")).length) fail("dictionary not ready");
  await escape();

  // 6. The translator is down: the card is added with its definition, and the popup says the translation is missing.
  stubs.translatorDown = true;
  await selectWord("ministère");
  await sleep(300);
  win.webContents.send("menu:add-card");
  await waitFor(win, `document.querySelector("[data-selection-added]")?.textContent.startsWith("Added.")`, "translator down");
  r.translatorDownNote = await popup("[data-selection-added]");
  stubs.translatorDown = false;
  const lonely = await cardsNamed("ministère");
  if (r.translatorDownNote !== "Added. The translation will be missing until the translator is running." || lonely.length !== 1 || lonely[0].translation !== "") fail("translator down");
  await escape();
  results.selectionMenu = true; // every step above throws on a mismatch
}

// Import logins from a browser (fake browser, no model): pick sites, confirm a sensitive one, import.
async function importLoginsChecks(win) {
  const jarsBefore = tmpJars();
  await js(win, `[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Import logins from browser")).click()`);
  await waitFor(win, `document.querySelector("[data-import-logins]")`, "import dialog");
  results.importOldButtonsGone = await js(win, `!document.body.textContent.includes("Use my Vivaldi login") && !document.body.textContent.includes("Use my Safari login")`);
  results.importBrowsers = await js(win, `[...document.querySelectorAll("[data-browser] option")].map((o) => o.textContent).join(",") === "Vivaldi,Safari,Chrome,Brave,Firefox,Edge,Opera"`);
  await js(win, `document.querySelector("[data-read]").click()`);
  await waitFor(win, `document.querySelector("[data-import-logins] [data-site]")`, "site list");
  const state = `Object.fromEntries([...document.querySelectorAll("[data-import-logins] [data-site]")].map((b) => [b.dataset.site, b.getAttribute("aria-checked") === "true"]))`;
  results.importSites = (await js(win, `JSON.stringify(Object.keys(${state}))`)) === JSON.stringify(["lemonde.fr", "bnpparibas.net", "deezer.com", "impots.gouv.fr", "unknown-shop.org"]);
  results.importNoGoogle = await js(win, `!document.querySelector("[data-site*=google]") && !document.querySelector("[data-site*=youtube]")`);
  results.importPreTicks = await js(win, `JSON.stringify(${state}) === JSON.stringify({ "lemonde.fr": true, "bnpparibas.net": false, "deezer.com": true, "impots.gouv.fr": false, "unknown-shop.org": false })`);
  results.importNoValues = await js(win, `!document.body.textContent.includes("SECRETVALUE")`);
  results.importCounts = await js(win, `document.querySelector("[data-site='lemonde.fr']").textContent.includes("4")`);
  // A sensitive site asks first; Cancel leaves it unticked, "Import it" ticks it.
  await js(win, `document.querySelector("[data-site='bnpparibas.net']").click()`);
  await waitFor(win, `document.querySelector("[data-confirm]")`, "sensitive confirmation");
  results.importConfirmShown = await js(win, `document.querySelector("[data-site='bnpparibas.net']").getAttribute("aria-checked") === "false"`);
  await js(win, `document.querySelector("[data-confirm-no]").click()`);
  results.importCancelled = await js(win, `!document.querySelector("[data-confirm]") && document.querySelector("[data-site='bnpparibas.net']").getAttribute("aria-checked") === "false"`);
  await js(win, `document.querySelector("[data-site='bnpparibas.net']").click()`);
  await waitFor(win, `document.querySelector("[data-confirm]")`, "confirmation again");
  await js(win, `document.querySelector("[data-confirm-yes]").click()`);
  results.importConfirmed = await js(win, `document.querySelector("[data-site='bnpparibas.net']").getAttribute("aria-checked") === "true"`);
  // Plain sites toggle without asking; search filters the list.
  await js(win, `document.querySelector("[data-site='unknown-shop.org']").click()`);
  await js(win, `document.querySelector("[data-site='unknown-shop.org']").click()`);
  results.importNoAskForPlain = await js(win, `!document.querySelector("[data-confirm]")`);
  await js(win, setField("[data-search]", "deez", "HTMLInputElement"));
  await sleep(150);
  results.importSearch = await js(win, `document.querySelectorAll("[data-import-logins] [data-site]").length === 1`);
  await js(win, setField("[data-search]", "", "HTMLInputElement"));
  await sleep(150);
  await shot(win, "7-import-logins");
  await js(win, `document.querySelector("[data-import]").click()`);
  await waitFor(win, `document.querySelector("[data-import-result]")`, "import result");
  results.importResult = (await js(win, `document.querySelector("[data-import-result]").firstChild.textContent`)) === "3 sites imported";
  await shot(win, "8-import-done");
  const cookies = await require("electron").session.fromPartition("persist:readr").cookies.get({});
  // The three ticked sites' cookies (with lemonde.fr's subdomain), and none of the others'. Cookies the
  // app's own browsing set (say, a feed's site) may sit beside them.
  details.importedCookieHosts = [...new Set(cookies.map((c) => c.domain.replace(/^\./, "")))].sort();
  results.importedCookieHosts = ["abo.lemonde.fr", "lemonde.fr", "bnpparibas.net", "deezer.com"].every((h) => details.importedCookieHosts.includes(h))
    && !details.importedCookieHosts.some((h) => ["impots.gouv.fr", "unknown-shop.org", "accounts.google.com", "youtube.com"].includes(h));
  results.importSaved = JSON.parse(fs.readFileSync(path.join(userData, "library", "import-sites.json"), "utf8")).sites.sort().join(",") === "bnpparibas.net,deezer.com,lemonde.fr";
  results.importBrowserSaved = JSON.parse(fs.readFileSync(path.join(userData, "library", "browser-login.json"), "utf8")).browser === "vivaldi";
  await js(win, `[...document.querySelectorAll("[data-import-logins] button")].find((b) => b.textContent.trim() === "Close").click()`);
  await waitFor(win, `!document.querySelector("[data-import-logins]")`, "dialog closed");
  results.importTempJarsGone = tmpJars() === jarsBefore;
}

const flWin = (win) => BrowserWindow.getAllWindows().find((w) => w !== win && !w.isDestroyed());
async function flWaitFor(win, pred, label, t = 10000) {
  const w = flWin(win);
  if (!w) throw new Error(`no floating window for ${label}`);
  return waitFor(w, pred, label, t);
}

// Pop out while reading aloud: the window shows the spoken sentence and the next few,
// previous/next move through the article, and a station takes over from the reading.
async function floatingReadAloudChecks(win) {
  await js(win, `document.querySelector("[data-reader-popout]").click()`);
  for (let i = 0; i < 100 && !flWin(win); i++) await sleep(100);
  const w = flWin(win);
  results.fl = { opened: Boolean(w) };
  if (!w) return;
  w.setIgnoreMouseEvents(true);
  await new Promise((r) => (w.webContents.isLoading() ? w.webContents.once("did-finish-load", r) : r()));
  await flWaitFor(win, `document.querySelector("[data-fl-current]")`, "floating current sentence");
  const fl = (code) => js(w, code);
  const mainActive = () => js(win, `document.querySelector("[data-active]")?.textContent ?? null`);
  // Pause from the floating window so the comparison doesn't race the reading.
  await fl(`document.querySelector("[data-fl-toggle]").click()`);
  await waitFor(win, `document.querySelector("[data-reader-toggle]")?.title === "Play"`, "paused from floating");
  results.fl.pausedFromFloating = true;
  for (let i = 0; i < 30 && !win.isMinimized(); i++) await sleep(100); // minimising is asynchronous
  results.fl.minimisedMain = win.isMinimized(); // popping out gets Readr out of the way
  win.restore(); // the rest of this run reads with the window up
  for (let i = 0; i < 30 && win.isMinimized(); i++) await sleep(100);
  await sleep(800);
  results.fl.header = await fl(`["[data-fl-prev]", "[data-fl-toggle]", "[data-fl-next]", "[data-fl-translation]", "[data-fl-open]", "[data-fl-close]"].every((q) => Boolean(document.querySelector(q)))`);
  results.fl.title = (await fl(`document.querySelector("[data-fl-title]").textContent`)) === "Les archives oubliées de la presse algérienne";
  const counter = () => fl(`document.querySelector("[data-fl-counter]")?.textContent ?? null`);
  const currentText = () => fl(`document.querySelector("[data-fl-current] > div")?.textContent ?? null`);
  results.fl.currentIsSpoken = (await currentText()) === (await mainActive());
  results.fl.sentencesShown = (await fl(`document.querySelectorAll("[data-fl-sentence]").length`)) === 4; // the spoken one and the next three
  results.fl.noPreview = await fl(`!document.querySelector("[data-fl-preview]")`);
  await waitFor(w, `document.querySelector("[data-fl-translation-line]")`, "floating translation", 15000).catch(() => undefined);
  details.flTranslation = await fl(`document.querySelector("[data-fl-translation-line]")?.textContent ?? null`);
  results.fl.translation = details.flTranslation === translations[await currentText()];
  await shot(w, "fl-1-readaloud");
  // A card's word as written in its example ("mange" for manger) is marked saved, by the playing article's language.
  {
    const word = await fl(`[...document.querySelectorAll("[data-fl-word]")].map((e) => e.textContent).find((t) => t.length > 5)`);
    const card = { lang: "fr", form: "zzforme", translation: "", definition: null, example: { sentence: `${word} est là.`, sentenceTranslation: null, sourceKind: "article", sourceId: null, sourceTitle: null, sourceUrl: null, span: [0, word.length] } };
    const added = await js(win, `window.readr.cardsAdd(${JSON.stringify(card)})`);
    const marked = `[...document.querySelectorAll("[data-fl-word][data-saved]")].some((e) => e.textContent === ${JSON.stringify(word)})`;
    await flWaitFor(win, marked, "inflected word marked saved").catch(() => undefined);
    results.fl.inflectedMarked = await fl(marked);
    await fl(`[...document.querySelectorAll("[data-fl-word][data-saved]")].find((e) => e.textContent === ${JSON.stringify(word)})?.click()`);
    await flWaitFor(win, `document.querySelector("[data-fl-tip] [data-fl-save]")`, "tip for the saved word").catch(() => undefined);
    results.fl.inflectedTipSaved = await fl(`(() => { const b = document.querySelector("[data-fl-tip] [data-fl-save]"); return Boolean(b && b.disabled && b.textContent.trim() === "Saved"); })()`);
    await fl(`document.querySelector("[data-fl-tip]")?.previousElementSibling?.click()`);
    if (added?.card) await js(win, `window.readr.cardsDelete(${JSON.stringify(added.card.id)})`);
    await flWaitFor(win, `!(${marked})`, "mark gone with the card").catch(() => undefined);
  }
  // Where the reading was paused depends on how long the window took to load: go to the third sentence,
  // so the word looked up below (and the card it makes) is always the same.
  for (let i = 0; i < 6 && (await counter()) !== "3/9"; i++) {
    const before = await counter();
    const button = Number(before?.match(/^(\d+)/)?.[1]) > 3 ? "[data-fl-prev]" : "[data-fl-next]";
    await fl(`document.querySelector(${JSON.stringify(button)}).click()`);
    await waitFor(w, `document.querySelector("[data-fl-counter]")?.textContent !== ${JSON.stringify(before)}`, "step to the third sentence");
  }
  // Next sentence advances (and reads it); previous goes back.
  const c1 = await counter();
  const t1 = await currentText();
  await fl(`document.querySelector("[data-fl-next]").click()`);
  await waitFor(w, `document.querySelector("[data-fl-counter]")?.textContent !== ${JSON.stringify(c1)}`, "next sentence");
  results.fl.nextAdvanced = (await currentText()) !== t1 && (await currentText()) === (await mainActive());
  details.flCounter = [c1, await counter()];
  const [n1, n2] = details.flCounter.map((c) => c?.match(/^(\d+)\/9$/)?.[1]);
  results.fl.counter = Boolean(n1) && Number(n2) === Number(n1) + 1;
  await fl(`document.querySelector("[data-fl-prev]").click()`);
  await waitFor(w, `document.querySelector("[data-fl-counter]")?.textContent === ${JSON.stringify(c1)}`, "previous sentence");
  results.fl.prevWentBack = (await currentText()) === t1;
  // Click-to-lookup and Save work as for radio, with the article's sentence.
  await fl(`[...document.querySelectorAll("[data-fl-current] [data-fl-word]")].find((e) => e.textContent.length > 4).click()`);
  await flWaitFor(win, `document.querySelector("[data-fl-tip]")`, "floating tooltip");
  await fl(`document.querySelector("[data-fl-tip] [data-fl-save]").click()`);
  await sleep(800);
  results.fl.cardSavedWithArticle = await js(win, `window.readr.cardsList("fr").then((l) => Promise.all(l.map((c) => window.readr.cardsExamples(c.id)))).then((all) => all.flat().some((e) => (e.sourceUrl ?? "").includes("article.html") && e.sentence === ${JSON.stringify(t1)}))`);
  await fl(`document.querySelector("[data-fl-tip]").previousElementSibling.click()`);
  // Open in Readr: back at the article from another page.
  await js(win, `[...document.querySelectorAll("nav button")].find((b) => b.textContent.includes(${q(en.nav.home)})).click()`);
  await waitFor(win, `document.querySelector("[data-home-lang]")`, "Home again");
  win.minimize();
  for (let i = 0; i < 30 && !win.isMinimized(); i++) await sleep(100);
  await fl(`document.querySelector("[data-fl-open]").click()`);
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées") && !document.querySelector("[data-home-lang]")`, "open in Readr");
  results.fl.openInReadr = true;
  for (let i = 0; i < 30 && win.isMinimized(); i++) await sleep(100);
  results.fl.restoredByOpen = !win.isMinimized();
  results.fl.stillReadingAfterOpen = await js(win, `Boolean(document.querySelector("[data-reader-bar]"))`);
  // Closing the floating window does not bring Readr back.
  win.minimize();
  await sleep(300);
  await fl(`document.querySelector("[data-fl-close]").click()`);
  for (let i = 0; i < 50 && flWin(win); i++) await sleep(100);
  await sleep(300);
  results.fl.closeLeavesMainMinimised = !flWin(win) && win.isMinimized();
  win.restore();
  await sleep(300);
}

// Radio and read-aloud never play at once, and the floating window follows whichever is.
async function neverBothChecks(win, base) {
  const r = (results.never = {});
  const listenButton = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Listen")`;
  const flTitle = () => (flWin(win) ? js(flWin(win), `document.querySelector("[data-fl-title]")?.textContent ?? null`) : null);
  await js(win, `${listenButton}.click()`);
  await waitFor(win, `document.querySelector("[data-reader-bar]")`, "reading again", 15000);
  await js(win, `document.querySelector("[data-reader-popout]").click()`);
  for (let i = 0; i < 100 && !flWin(win); i++) await sleep(100);
  flWin(win)?.setIgnoreMouseEvents(true);
  await flWaitFor(win, `document.querySelector("[data-fl-current]")`, "floating shows the article", 15000);
  r.floatingShowsArticle = (await flTitle()).includes("archives oubliées");
  // Starting a station ends the reading, and the window switches to the station.
  await js(win, `[...document.querySelectorAll("[data-group=live] button")].find((b) => b.textContent.includes("franceinfo")).click()`);
  await flWaitFor(win, `document.querySelector("[data-fl-title]")?.textContent.includes("franceinfo")`, "floating switches to the station", 15000);
  r.floatingSwitchedToRadio = true;
  r.floatingRadioHasNoSentenceSkip = await js(flWin(win), `!document.querySelector("[data-fl-prev]") && !document.querySelector("[data-fl-next]") && !document.querySelector("[data-fl-counter]")`);
  await shot(flWin(win), "fl-2-radio-after-reading");
  r.readerBarGone = await js(win, `!document.querySelector("[data-reader-bar]")`);
  const before = seen.spoken.length;
  await sleep(3500);
  r.readingStopped = seen.spoken.length === before;
  r.radioBarShown = await js(win, `Boolean(document.querySelector("[data-radio-bar]"))`);
  // Reading an article with a station selected pauses the station, and the window shows the article again.
  await js(win, openUrlViaUi(`${base}/article.html?again`));
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées") && !document.querySelector("[data-radio-panel]")`, "article over the station", 15000);
  await js(win, `${listenButton}.click()`);
  await flWaitFor(win, `document.querySelector("[data-fl-current]")`, "floating back to the article", 15000);
  r.floatingBackToArticle = !(await flTitle()).includes("franceinfo");
  r.radioPausedByReading = await js(win, `[...document.querySelectorAll("audio")].every((a) => a.paused) && document.querySelector("[data-radio-status]")?.textContent.includes("Paused")`);
  // Opening the station's transcript mid-reading keeps the reading place and the article's name in the bar,
  // and "back to the article" returns to the spoken sentence.
  await waitFor(win, `/· ([2-9]|\\d\\d)\\/\\d+/.test(document.querySelector("[data-reader-source]")?.textContent ?? "")`, "reading past the first sentence again", 15000);
  await js(win, `document.querySelector("[data-reader-toggle]").title === "Pause" && document.querySelector("[data-reader-toggle]").click()`);
  await sleep(300);
  const place = () => js(win, `document.querySelector("[data-reader-source]").textContent.match(/· (\\d+)\\/(\\d+)/).slice(1).join("/")`);
  const placeBefore = await place();
  await js(win, `document.querySelector("[data-open-transcript]").click()`);
  await waitFor(win, `document.querySelector("[data-radio-panel]")`, "transcript open while reading", 15000);
  await sleep(300);
  r.transcriptKeepsPlace = (await place()) === placeBefore;
  r.transcriptKeepsLabel = await js(win, `document.querySelector("[data-reader-source]").textContent.includes("Now reading") && !document.querySelector("[data-reader-source]").textContent.includes("Radio") && document.querySelector("[data-reader-title]").textContent.includes("archives oubliées")`);
  await js(win, `document.querySelector("[data-reader-title]").click()`);
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées") && document.querySelector("[data-active]")`, "back at the article from the transcript");
  r.backFromTranscriptAtSpokenSentence = (await place()) === placeBefore && (await js(win, `document.querySelectorAll("[data-active]").length === 1 && !document.querySelector("[data-radio-panel]")`));
  // Stopping the reading leaves the station in the window; stopping the station closes it.
  await js(win, `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Stop").click()`);
  await flWaitFor(win, `document.querySelector("[data-fl-title]")?.textContent.includes("franceinfo")`, "floating shows the station again", 15000);
  r.stopReadingLeavesStation = true;
  await js(win, `document.querySelector("[data-radio-stop]").click()`);
  await sleep(1000);
  r.closedWhenNothingPlays = !flWin(win);

  // A station previewed from the finder ends the reading at once, before its stream connects
  // (the stub stream never does, so only the immediate path can have stopped it).
  radioDown = false;
  await js(win, `${listenButton}.click()`);
  await waitFor(win, `document.querySelector("[data-reader-bar]")`, "reading before the finder", 15000);
  await js(win, `[...document.querySelectorAll("[data-group=live] [data-find-stations]")][0].click()`);
  await waitFor(win, `document.querySelector("[data-station] button[title^='Play']")`, "finder results", 15000);
  await js(win, `document.querySelector("[data-station] button[title^='Play']").click()`);
  await sleep(300);
  r.previewEndsReadingAtOnce = await js(win, `!document.querySelector("[data-reader-bar]") && !document.querySelector("[data-radio-status]")?.textContent.startsWith("●")`);
  await js(win, `document.querySelector("[data-radio-stop]")?.click()`);
  radioDown = true;
  await js(win, `window.readr.liveStop()`);
  await js(win, openUrlViaUi(`${base}/article.html?final`));
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "article after finder", 15000);
}

// Back and Forward: a station plays while Readr goes Home, to Cards and to an article; Back twice lands on Cards,
// then Home, and the station never stops; Forward retraces. The buttons grey out at the ends of the history, ⌘[
// and ⌘] work except while typing, and a page comes Back at the scroll position it was left at.
async function navigationChecks(win, base) {
  const r = (results.nav = {});
  const url = `${base}/tone.wav`;
  const station = { id: "nav-tone", name: "Tone FM", url, homepage: "", favicon: "", country: "", countrycode: "", tags: [], bitrate: 128, hls: false, languages: ["fr"], codec: "WAV" };
  await js(win, `window.readr.previewStation(${JSON.stringify(station)})`);
  await js(win, openUrlViaUi(url));
  const audio = `document.querySelector("audio[data-radio-audio]")`;
  const playing = `(${audio} && !${audio}.paused && ${audio}.currentTime > 0.3)`;
  await waitFor(win, playing, "the tone station playing", 15000);
  r.onLivePage = await js(win, `Boolean(document.querySelector("[data-live-preview]"))`);
  const nav = (id) => js(win, `document.querySelector("[data-nav=${id}]").click()`);
  const button = (which) => `document.querySelector("[data-nav-${which}]")`;
  const onHome = `Boolean(document.querySelector("[data-home-lang]"))`;
  const onCards = `Boolean(document.querySelector("[data-cards-total]"))`;
  const onArticle = `Boolean(document.querySelector("h1")?.textContent.includes("archives oubliées")) && !document.querySelector("[data-cards-total]")`;
  await nav("home");
  await waitFor(win, onHome, "Home");
  await nav("cards");
  await waitFor(win, onCards, "Cards");
  await js(win, openUrlViaUi(`${base}/article.html?nav`));
  await waitFor(win, onArticle, "an article");
  r.forwardDisabledAtEnd = await js(win, `${button("forward")}.disabled && !${button("back")}.disabled`);
  // Where the article was left, to come back to.
  await sleep(500);
  const scrolled = await js(win, `(() => { const m = document.querySelector("main"); m.scrollTop = Math.min(400, m.scrollHeight - m.clientHeight); return m.scrollTop; })()`);
  await sleep(300);
  const clock = () => js(win, `${audio}?.currentTime ?? -1`);
  const t0 = await clock();
  await js(win, `${button("back")}.click()`);
  await waitFor(win, onCards, "Back to Cards");
  r.backToCards = true;
  await js(win, `${button("back")}.click()`);
  await waitFor(win, onHome, "Back to Home");
  r.backToHome = true;
  await sleep(1500);
  r.stillPlaying = (await js(win, playing)) && (await clock()) > t0 + 1;
  r.radioBarShown = await js(win, `Boolean(document.querySelector("[data-radio-bar]"))`);
  r.bothEnabledInMiddle = await js(win, `!${button("forward")}.disabled && !${button("back")}.disabled`);
  await js(win, `${button("forward")}.click()`);
  await waitFor(win, onCards, "Forward to Cards");
  // ⌘] goes Forward, back to the article, where it was left.
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "]", metaKey: true }))`);
  await waitFor(win, onArticle, "⌘] to the article");
  r.forwardRetraces = true;
  await sleep(500);
  details.navScroll = [scrolled, await js(win, `document.querySelector("main").scrollTop`)];
  r.scrollRestored = scrolled > 0 && Math.abs(details.navScroll[1] - scrolled) <= 2;
  // ⌘[ goes Back, but not from inside a text field.
  await js(win, `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Add article").click()`);
  await sleep(150);
  await js(win, `document.querySelector("input[placeholder^='Paste']").dispatchEvent(new KeyboardEvent("keydown", { key: "[", metaKey: true, bubbles: true }))`);
  await sleep(500);
  r.noBackWhileTyping = await js(win, onArticle);
  // Escape closes the field (a hidden window may never report the blur).
  await js(win, `document.querySelector("input[placeholder^='Paste']").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await waitFor(win, `!document.querySelector("input[placeholder^='Paste']")`, "the paste field closed");
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "[", metaKey: true }))`);
  await waitFor(win, onCards, "⌘[ to Cards");
  r.keyboardBack = true;
  r.stillPlayingAtEnd = await js(win, playing);
  await shot(win, "10-back-forward");
  await js(win, `document.querySelector("[data-radio-stop]")?.click()`);
  await js(win, `window.readr.liveStop()`);
}

/** Presses Listen, saying what the page showed instead when it isn't there. */
async function clickListen(win) {
  const shown = await js(win, `(() => { const b = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Listen"); if (b) { b.click(); return true; } return location.href + " | " + document.querySelector("main")?.innerText.slice(0, 200); })()`);
  if (shown !== true) throw new Error(`no Listen button: ${shown}`);
}

// Going where Readr already is adds no history entry; going Back onto an address that never finished opening
// opens it in place without taking over read-aloud.
async function historyHygieneChecks(win, base) {
  const r = (results.history = {});
  const row = `[...document.querySelectorAll("main [data-article-title]")].find((e) => e.textContent.includes("archives oubliées"))`;
  const back = () => js(win, `document.querySelector("[data-nav-back]").click()`);
  const onHome = `Boolean(document.querySelector("[data-home-lang]"))`;
  const onCards = `Boolean(document.querySelector("[data-cards-total]"))`;
  await js(win, `document.querySelector("[data-nav=home]").click()`);
  await waitFor(win, onHome, "Home");
  await js(win, `document.querySelector("[data-nav=cards]").click()`);
  await waitFor(win, onCards, "Cards");
  await js(win, `document.querySelector("[data-nav=cards]").click()`);
  await sleep(300);
  await back();
  await waitFor(win, `${onHome} || ${onCards}`, "Back from Cards");
  r.cardsTwiceOneEntry = await js(win, onHome);
  // An article opened from the reading list, then its address opened again: Back is the list.
  await js(win, `document.querySelector("[data-nav=reading-list]").click()`);
  await waitFor(win, `${row}`, "reading list page");
  // The row's article: the first saved one with that title, as the list shows them.
  const rowUrl = await js(win, `window.readr.library().then((l) => l.find((a) => a.kind !== "radio" && a.kind !== "tv" && !a.archived && a.title.includes("archives oubliées")).url)`);
  await js(win, `${row}.closest("button").click()`);
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "article from the list");
  await js(win, openUrlViaUi(rowUrl));
  await sleep(1500);
  await back();
  await waitFor(win, `document.querySelector("main [data-page=list-reading-list]") || !document.querySelector("h1")`, "Back from the article");
  r.rowTwiceOneEntry = await js(win, `Boolean(document.querySelector("main [data-page=list-reading-list]"))`);
  // Reading aloud; an address that takes a while is left before it opens; Back to it opens it, reading carries on.
  await js(win, `${row}.closest("button").click()`);
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "article to read");
  await clickListen(win);
  await waitFor(win, `document.querySelector("[data-reader-bar]")`, "reading", 15000);
  await js(win, openUrlViaUi(`${base}/slow/article.html`));
  await sleep(400);
  await js(win, `document.querySelector("[data-nav=home]").click()`);
  await waitFor(win, onHome, "Home before it opened");
  await sleep(4500);
  await back();
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "the unfinished address opened", 15000);
  // Opening it for real would have made it the article read aloud, which ends the reading and its bar.
  await sleep(1000);
  r.backOntoOpenKeepsReading = await js(win, `Boolean(document.querySelector("[data-reader-bar]"))`);
  // Its entry is the article now: Forward to Home and Back again shows it at once, with nothing to open.
  await js(win, `document.querySelector("[data-nav-forward]").click()`);
  await waitFor(win, onHome, "Forward past the opened address");
  await back();
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées") || document.body.innerText.includes(${q(en.app.opening)})`, "Back to it again");
  r.backToOpenedShowsArticle = await js(win, `!document.body.innerText.includes(${q(en.app.opening)})`);
}

// A TV channel plays while Readr goes Home, and its picture is back in the stage on Back.
async function tvBackChecks(win, base) {
  const r = (results.tvBack = {});
  // Channels only play from public hosts: a reserved example name stands in, sent to the local tone.
  const url = "http://tv.readr.example/tone.wav";
  require("electron").session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://tv.readr.example/*"] }, (_d, cb) => cb({ redirectURL: `${base}/tone.wav?tv` }));
  const channel = { id: "nav-tv", name: "Tone TV", url, website: "", country: "FR", languages: ["fr"], categories: [] };
  await js(win, `window.readr.previewChannel(${JSON.stringify(channel)})`);
  await js(win, openUrlViaUi(url));
  const video = `document.querySelector("video[data-tv-video]")`;
  const playing = `(${video} && !${video}.paused && ${video}.currentTime > 0.3)`;
  const inStage = `Boolean(${video}?.closest("[data-tv-stage]"))`;
  await waitFor(win, `${playing} && ${inStage}`, "the channel playing in its stage", 15000).catch(async (e) => {
    details.tvState = await js(win, `JSON.stringify({ video: Boolean(${video}), paused: ${video}?.paused, t: ${video}?.currentTime, err: ${video}?.error?.code, stage: Boolean(document.querySelector("[data-tv-stage]")), main: document.querySelector("main").innerText.slice(0, 160) })`);
    throw e;
  });
  await js(win, `document.querySelector("[data-nav=home]").click()`);
  await waitFor(win, `document.querySelector("[data-home-lang]")`, "Home with TV");
  await sleep(1000);
  r.playsOnHome = await js(win, `${playing} && !${inStage}`);
  await js(win, `document.querySelector("[data-nav-back]").click()`);
  await waitFor(win, inStage, "the channel's stage again");
  await sleep(1000);
  r.backInStagePlaying = await js(win, `${playing} && ${inStage}`);
  await js(win, `document.querySelector("[data-radio-stop]")?.click()`);
  await js(win, `window.readr.liveStop()`);
}

// Deleting the article being read aloud ends the reading; Back to it says it is gone.
async function deleteWhileReadingChecks(win, base) {
  const r = (results.deleteReading = {});
  await js(win, openUrlViaUi(`${base}/article.html?delete`));
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "article to delete");
  await clickListen(win);
  await waitFor(win, `document.querySelector("[data-reader-bar]")`, "reading before delete", 15000);
  await js(win, `document.querySelector(${q(`button[title="${en.panel.remove}"]`)}).click()`);
  await waitFor(win, `document.querySelector("[data-home-lang]")`, "Home after delete");
  await sleep(500);
  r.readingEnded = await js(win, `!document.querySelector("[data-reader-bar]")`);
  await js(win, `document.querySelector("[data-nav-back]").click()`);
  await waitFor(win, `document.body.innerText.includes(${q(en.app.articleMissing)})`, "the deleted article's page");
  r.backSaysGone = await js(win, `!document.querySelector("[data-reader-bar]") && !document.querySelector("h1")`);
}

const setField = (selector, value, proto = "HTMLSelectElement") => `(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  Object.getOwnPropertyDescriptor(window.${proto}.prototype, "value").set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event(${JSON.stringify(proto === "HTMLSelectElement" ? "change" : "input")}, { bubbles: true }));
})()`;

// The station finder: a down Radio Browser is reported without hiding saved
// stations; once up, filters search, Save files a station, Play opens it.
async function radioFinderChecks(win) {
  const findStations = `[...document.querySelectorAll("[data-group=live] [data-find-stations]")][0].click()`;
  await js(win, findStations);
  await waitFor(win, `document.querySelector("[data-finder-error]")?.textContent.includes("Radio Browser is unreachable.")`, "finder error");
  results.finderDownMessage = true;
  results.savedStillListed = await js(win, `document.querySelector("[data-group=live]")?.textContent.includes("franceinfo")`);

  radioDown = false;
  await js(win, setField("[data-finder-language]", "ar"));
  await js(win, setField("[data-finder-topic]", "news"));
  await waitFor(win, `document.querySelector("[data-station=st-news]") && !document.querySelector("[data-station=st-music]")`, "news results");
  results.finderQuery = JSON.stringify(seen.radioQueries.at(-1)) === JSON.stringify({ language: "ar", tag: "news" });
  results.finderErrorCleared = await js(win, `!document.querySelector("[data-finder-error]")`);
  await js(win, setField("[data-finder-topic]", ""));
  await waitFor(win, `document.querySelector("[data-station=st-music]")`, "all results");
  await js(win, setField("[data-finder-topic]", "news"));
  await waitFor(win, `document.querySelector("[data-station=st-news]") && !document.querySelector("[data-station=st-music]")`, "news results again");
  results.cachedSearch = seen.radioQueries.filter((q) => q.tag === "news" && q.language === "ar").length === 1;
  await shot(win, "6-radio-finder");

  // Save files the station under the chosen language (Arabic, which is not the one showing).
  await js(win, `document.querySelector("[data-station=st-news] [data-save]").click()`);
  await waitFor(win, `document.querySelector("[data-save-language]")`, "language picker");
  results.pickerDefault = (await js(win, `document.querySelector("[data-save-language]").value`)) === "ar";
  await js(win, `document.querySelector("[data-save-confirm]").click()`);
  await waitFor(win, `window.readr.stations().then((l) => l.some((s) => s.id === "st-news" && s.lang === "ar"))`, "station saved under Arabic");
  results.savedUnderAr = true;

  // Play a station that isn't saved: a dialect notice for Arabic that isn't news,
  // and none for the news station.
  await js(win, setField("[data-finder-topic]", ""));
  await waitFor(win, `document.querySelector("[data-station=st-music]")`, "music station listed");
  await js(win, `document.querySelector("[data-station=st-music] button[title^='Play']").click()`);
  await waitFor(win, `document.querySelector("[data-radio-status]")`, "radio stage");
  await waitFor(win, `document.querySelector("[data-dialect-note]")`, "dialect note");
  results.dialectNote = (await js(win, `document.querySelector("[data-dialect-note]").textContent.trim()`)) === "Captions are trained mostly on Modern Standard Arabic and may be unreliable for dialect.";
  results.listenHidden = await js(win, `![...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Listen")`);
  results.stationNotSaved = await js(win, `window.readr.stations().then((l) => !l.some((s) => s.id === "st-music"))`);
  // Changing a previewed station's language is for this session only; Save station files it.
  results.previewHasSave = await js(win, `Boolean(document.querySelector("[data-station-save]"))`);
  await js(win, setField("[data-radio-language]", "fr"));
  await waitFor(win, `document.querySelector("[data-radio-language]")?.value === "fr"`, "preview language");
  results.previewLangNotSaved = await js(win, `window.readr.stations().then((l) => !l.some((s) => s.id === "st-music"))`);
  // Playing an Arabic station from the finder did not switch the language.
  results.noAutoSwitch = await js(win, `${CURRENT_LANG} === "fr"`);
  await chooseLang(win, "ar");
  await waitFor(win, `[...document.querySelectorAll("[data-group=live] button")].some((b) => b.textContent.includes("صوت لبنان"))`, "Arabic station listed");
  await js(win, `[...document.querySelectorAll("[data-group=live] button")].find((b) => b.textContent.includes("صوت لبنان")).click()`);
  await waitFor(win, `document.querySelector("[data-radio-language]")`, "language select");
  results.noDialectForNews = await js(win, `!document.querySelector("[data-dialect-note]")`);
  await js(win, setField("[data-radio-language]", "fr"));
  await waitFor(win, `document.querySelector("[data-radio-language]")?.value === "fr"`, "station moved");
  results.movedToFr = await js(win, `window.readr.stations().then((l) => l.find((s) => s.id === "st-news")?.lang === "fr")`);
  // Find stations starts on the language showing.
  await js(win, `[...document.querySelectorAll("[data-group=live] [data-find-stations]")][0].click()`);
  await waitFor(win, `document.querySelector("[data-finder-language]")?.value === "ar"`, "finder on Arabic");
  results.finderStartsOnArabic = true;
  await js(win, `window.readr.liveStop()`);
}

/** An Arabic article inside the English chrome: its title and standfirst run right to left in a content
 * wrapper; the byline and its Reading list row stay left to right, the Arabic names isolated in them. */
async function arabicArticleChecks(win, base) {
  const r = (results.arabicArticle = {});
  await js(win, openUrlViaUi(`${base}/ar-article.html`));
  await waitFor(win, `document.querySelector("[data-article-content] h1")?.textContent.includes("أرشيف")`, "Arabic article");
  r.contentRtl = await js(win, `(() => { const w = document.querySelector("[data-article-content]"); return w.dir === "rtl" && w.lang === "ar" && getComputedStyle(w.querySelector("h1")).direction === "rtl"; })()`);
  r.subtitleRtl = await js(win, `(() => { const p = document.querySelector("[data-article-subtitle]"); return Boolean(p) && p.textContent.includes("الباحثون") && getComputedStyle(p).direction === "rtl" && p.lang === "ar"; })()`);
  r.bylineLtr = await js(win, `(() => { const b = document.querySelector("[data-article-byline]"); return getComputedStyle(b).direction === "ltr" && b.textContent.includes("By \\u2068سارة منصور\\u2069") && b.textContent.includes("min read"); })()`);
  await checkChrome(win, "arabic article");
  await shot(win, "9-arabic-article");
  // Its Reading list row: "⁨الجزيرة نت⁩ · 2 min", left to right, the source isolated so it never mirrors the row.
  await js(win, `document.querySelector("[data-nav=reading-list]").click()`);
  await waitFor(win, `[...document.querySelectorAll("[data-article-meta]")].some((m) => m.textContent.includes("الجزيرة نت"))`, "Arabic row in Reading list");
  r.libraryRowLtr = await js(win, `(() => {
    const m = [...document.querySelectorAll("[data-article-meta]")].find((x) => x.textContent.includes("الجزيرة نت"));
    return m.dir === "ltr" && getComputedStyle(m).direction === "ltr" && /^\\u2068الجزيرة نت\\u2069 · \\d+ min$/.test(m.textContent)
      && getComputedStyle(m.parentElement.querySelector("[data-article-title]")).direction === "rtl";
  })()`);
  await checkChrome(win, "reading list");
  await shot(win, "9-reading-list-ar");
}

run()
  .then(() => {
    console.log("E2E_DETAILS " + JSON.stringify(details));
    finish(app, "E2E_RESULTS", results);
  })
  .catch((err) => {
    console.log("E2E_FAILED " + err.message + " " + JSON.stringify(results) + " " + JSON.stringify(details));
    app.exit(1);
  });
