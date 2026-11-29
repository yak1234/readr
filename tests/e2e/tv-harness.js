// End-to-end check of Live TV's two layouts. A channel (a reserved example host, redirected to a local
// tone) plays, and its captions are fed through the live events the recogniser would send. At 1,400 px
// the picture sits left (62%) with the teleprompter right: the newest sentence solid, two earlier ones
// fading, the words being heard apart; a word opens its popup, right-click Add makes a card from the
// current line (with its live sentence), "Transcript" swaps in the whole transcript, and on-video
// subtitles start off and are remembered. At 1,000 px the page is stacked, with no overlap. An Arabic
// channel's teleprompter runs right to left inside the English chrome. Runs hidden, on its own userData.
//
//   npm run build && npx electron tests/e2e/tv-harness.js [outDir]

const { app, BrowserWindow, ipcMain, session } = require("electron");
const { DatabaseSync } = require("node:sqlite");
const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sleep, js, waitFor, screenshots, finish } = require("./fixtures");
const en = require("../../src/i18n/en.json");
const q = JSON.stringify;

const last = process.argv[process.argv.length - 1];
const outDir = path.resolve(last.endsWith(".js") ? fs.mkdtempSync(path.join(os.tmpdir(), "readr-tv-shots-")) : last);
fs.mkdirSync(outDir, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-tv-"));
app.setPath("userData", userData);

process.env.READR_NO_SIDECAR = "1";
process.env.READR_HIDDEN = "1";
process.env.READR_SIDECAR_PORT = "18789"; // the stub below: never a running Readr's real servers
process.env.READR_TTS_PORT = "18790";
process.env.READR_RADIO_BROWSER = "http://127.0.0.1:9";
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
app.dock?.hide();

const results = {};
const details = {};
const shot = screenshots(outDir);

const FR = [
  "Bonsoir et bienvenue dans ce journal.",
  "Le gouvernement présente ce soir son budget.",
  "Les syndicats appellent à la grève jeudi.",
  "La ministre répondra aux questions des députés demain matin.",
];
const AR = [
  "مساء الخير وأهلا بكم في هذه النشرة.",
  "تعرض الحكومة ميزانيتها هذا المساء.",
  "تدعو النقابات إلى الإضراب يوم الخميس.",
  "سترد الوزيرة على أسئلة النواب صباح الغد.",
];
const TRANSLATIONS = {
  [FR[0]]: "Good evening and welcome to this bulletin.",
  [FR[1]]: "The government presents its budget tonight.",
  [FR[2]]: "The unions are calling for a strike on Thursday.",
  [FR[3]]: "The minister will answer the deputies' questions tomorrow morning.",
  [AR[0]]: "Good evening and welcome to this bulletin.",
  [AR[1]]: "The government presents its budget this evening.",
  [AR[2]]: "The unions are calling for a strike on Thursday.",
  [AR[3]]: "The minister will answer the deputies' questions tomorrow morning.",
};

/** Three minutes of a quiet low tone (8 kHz mono WAV): a stand-in channel that plays without the network. */
const toneWav = (() => {
  const rate = 8000, n = rate * 180, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 110 * i) / rate) * 600), 44 + i * 2);
  return b;
})();

function serve(port, handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function startServers() {
  const tone = await serve(0, (_req, res) => {
    res.setHeader("content-type", "audio/wav");
    res.setHeader("access-control-allow-origin", "*");
    res.end(toneWav);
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
  // The translator, dictionary and phrase routes the teleprompter's words use.
  await serve(18789, async (req, res) => {
    if (req.url === "/health") return json(res, { ok: true, translator: "stub", stanza: true, dictionary: true, message: "Ready" });
    const body = await readBody(req);
    if (req.url === "/translate") return json(res, { translations: body.sentences.map((s) => TRANSLATIONS[s] ?? `[EN] ${s}`) });
    if (req.url === "/lookup") return json(res, { word: body.word, lemma: body.word, pos: "NOUN", morph: {}, ipa: "", senses: [{ pos: "noun", glosses: ["strike"], tags: [] }], mtGloss: "strike", dictionaryAvailable: true });
    if (req.url === "/phrase") return json(res, { start: body.start, end: body.end, form: body.sentence.slice(body.start, body.end), definition: "", snapped: false, ready: true });
    res.statusCode = 404;
    res.end();
  });
  return `http://127.0.0.1:${tone.address().port}`;
}

const openUrlViaUi = (url) => `(() => {
  const add = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${q(en.sidebar.addArticle)});
  add.click();
  return new Promise((r) => setTimeout(() => {
    const input = document.querySelector("input[placeholder^='Paste']");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${q(url)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.form.requestSubmit();
    r(true);
  }, 300));
})()`;

/** The recogniser stands in: liveStart only records the id the renderer gave it, and the harness sends
 * the events a live session would. */
let liveSid = null;
function stubRecogniser() {
  ipcMain.removeHandler("liveStart");
  ipcMain.handle("liveStart", (_e, _lang, _source, _url, sid) => {
    liveSid = sid;
  });
}
const liveEvent = (win, event) => win.webContents.send("live:event", { ...event, sid: liveSid });

/** A live session in the history with a row per sentence, so a card made from one names it. */
function seedLiveSentences(lang, texts) {
  const db = new DatabaseSync(path.join(userData, "readr.db"));
  const sessionId = crypto.randomUUID();
  db.prepare("insert into live_sessions (id, kind, station_id, station_name, lang, started_at, ended_at) values (?, 'tv', ?, ?, ?, ?, null)").run(sessionId, `tv-${lang}`, `Tone TV ${lang}`, lang, Date.now());
  const ids = texts.map((text, i) => {
    const id = crypto.randomUUID();
    db.prepare("insert into live_sentences (id, session_id, t, text, translation) values (?, ?, ?, ?, null)").run(id, sessionId, i * 4, text);
    return id;
  });
  db.close();
  return ids;
}

async function sendFinals(win, texts, ids) {
  for (let i = 0; i < texts.length; i++) {
    liveEvent(win, { type: "partial", text: texts[i].split(" ").slice(0, 3).join(" ") });
    await sleep(150);
    liveEvent(win, { type: "final", cues: [{ text: texts[i], start: i * 4, end: i * 4 + 3.5, id: ids[i] }] });
    await sleep(250);
  }
}

async function playChannel(win, base, { id, lang, name }) {
  const url = `http://tv.readr.example/${id}.wav`;
  const channel = { id, name, url, website: "", country: "FR", languages: [lang], categories: [] };
  await js(win, `window.readr.previewChannel(${q(channel)})`);
  await js(win, openUrlViaUi(url));
  const video = `document.querySelector("video[data-tv-video]")`;
  await waitFor(win, `${video} && !${video}.paused && ${video}.currentTime > 0.3 && ${video}.closest("[data-tv-stage]")`, `${name} playing in its stage`, 20000).catch(async (e) => {
    details.tvState = await js(win, `JSON.stringify({ video: Boolean(${video}), paused: ${video}?.paused, t: ${video}?.currentTime, err: ${video}?.error?.code, main: document.querySelector("main").innerText.slice(0, 200) })`);
    throw e;
  });
  const start = Date.now();
  while (liveSid === null && Date.now() - start < 5000) await sleep(100);
  if (liveSid === null) throw new Error("liveStart never called");
}

const VIDEO = `document.querySelector("video[data-tv-video]")`;
const PLAYING = `(${VIDEO} && !${VIDEO}.paused && ${VIDEO}.currentTime > 0.3)`;
const rect = (sel) => `(() => { const r = document.querySelector(${q(sel)})?.getBoundingClientRect(); return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } : null; })()`;

/** The window itself takes about half a second to go full screen after the page says it has. Leaving before
 * it has arrived leaves the page believing it is still full screen, so each full-screen step asks for this
 * before its click and waits for it after. */
function windowFullScreen(win) {
  return new Promise((resolve) => {
    win.once("enter-full-screen", () => setTimeout(resolve, 300));
    setTimeout(resolve, 10000);
  });
}

async function setWidth(win, width) {
  win.setSize(width, 860);
  await waitFor(win, `window.innerWidth === ${width}`, `window ${width} px wide`);
  await sleep(400);
}

async function run() {
  const base = await startServers();
  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  // Channels only play from public hosts: a reserved example name stands in, sent to the local tone.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://tv.readr.example/*"] }, (_d, cb) => cb({ redirectURL: `${base}/tone.wav?tv` }));
  stubRecogniser();
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
  await js(win, `localStorage.setItem("readr.settings.v1", JSON.stringify({ currentLang: "fr", targetLang: "en" }))`);
  win.webContents.reload();
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  await waitFor(win, `document.querySelector("[data-nav=home]")`, "the window");
  await setWidth(win, 1400);

  // ---------------------------------------------------------------- side by side, French
  const r = (results.sideBySide = {});
  const frIds = seedLiveSentences("fr", FR);
  await playChannel(win, base, { id: "tv-fr", lang: "fr", name: "Tone TV" });
  await waitFor(win, `document.querySelector("[data-tv-side]")`, "the side-by-side layout");
  r.listeningFirst = await js(win, `document.querySelector("[data-prompt-preview][data-live-waiting]")?.textContent === ${q(en.app.listening)}`);
  // One region reads the current line out; it stays the same element as lines come and go.
  await js(win, `window.__announcer = document.querySelector("[data-prompt-announcer]"); window.__readrRenders = {}; 0`);
  await sendFinals(win, FR, frIds);
  liveEvent(win, { type: "partial", text: "Et maintenant la météo" });
  await waitFor(win, `document.querySelector("[data-prompt-line=current] [data-prompt-translation]")?.textContent === ${q(TRANSLATIONS[FR[3]])}`, "the current line translated");
  await waitFor(win, `document.querySelector("[data-prompt-preview]")?.textContent === "Et maintenant la météo"`, "the words being heard");
  await sleep(900); // the line's arrival settles
  // The window around the page doesn't redraw for every caption: only what shows them does.
  details.rendersOverFinals = await js(win, `({ ...window.__readrRenders })`);
  r.shellQuietOnFinals = !details.rendersOverFinals.AppShell && details.rendersOverFinals.TeleprompterLines >= FR.length;

  // The picture: left, 62% of the page, the largest 16:9 box that fits, centred; the video plays in it.
  const main = await js(win, rect("main"));
  const pane = await js(win, rect("[data-tv-picture-pane]"));
  const stage = await js(win, rect("[data-tv-stage]"));
  const captions = await js(win, rect("[data-tv-captions]"));
  details.layout1400 = { main, pane, stage, captions };
  r.paneIs62 = Math.abs(pane.width / main.width - 0.62) < 0.01 && Math.abs(pane.left - main.left) < 1;
  r.fullHeight = Math.abs(pane.height - main.height) < 2;
  r.aspect = Math.abs(stage.width / stage.height - 16 / 9) < 0.02;
  r.centred = Math.abs((stage.left + stage.right) / 2 - (pane.left + pane.right) / 2) < 2 && Math.abs((stage.top + stage.bottom) / 2 - (pane.top + pane.bottom) / 2) < 2;
  r.captionsRight = captions.left >= pane.right - 1 && captions.right <= main.right + 1;
  r.noPageScroll = await js(win, `document.querySelector("main").scrollHeight <= document.querySelector("main").clientHeight + 1`);
  r.videoInPane = await js(win, `${PLAYING} && Boolean(${VIDEO}.closest("[data-tv-picture-pane] [data-tv-stage]"))`);
  // On-video subtitles are off here by default; the teleprompter carries the captions.
  r.subtitlesOffByDefault = await js(win, `!document.querySelector("[data-tv-subtitles-box]") && document.querySelector("[data-tv-subtitles]").getAttribute("aria-pressed") === "false"`);

  // The lines: the newest sentence current, two earlier ones fading, the words being heard apart.
  const lines = await js(win, `[...document.querySelectorAll("[data-prompt-line]")].map((l) => { const s = l.querySelector("[data-sentence-key]"); return { role: l.dataset.promptLine, text: s.textContent, key: s.dataset.sentenceKey, final: s.dataset.final, opacity: Number(l.style.opacity), size: parseFloat(getComputedStyle(s).fontSize) }; })`);
  details.lines = lines;
  r.currentIsNewest = lines.at(-1)?.role === "current" && lines.at(-1).text === FR[3] && lines.at(-1).opacity === 1;
  r.twoEarlierFading = lines.length === 3 && lines[0].text === FR[1] && lines[1].text === FR[2] && lines[0].opacity < lines[1].opacity && lines[1].opacity < 1;
  r.currentLarger = lines[2].size > lines[1].size;
  r.linesCarryKeys = lines.every((l) => /^\d+:\d+$/.test(l.key) && l.final === "true");
  r.previewApart = await js(win, `(() => { const p = document.querySelector("[data-prompt-preview]"); return p.dataset.final === "false" && p.dataset.sentenceKey === "live-preview" && !p.closest("[data-prompt-line]") && Number(getComputedStyle(p).opacity) < 0.6; })()`);
  r.contentFrench = await js(win, `(() => { const t = document.querySelector("[data-teleprompter]"); return t.lang === "fr" && getComputedStyle(t).direction === "ltr"; })()`);
  r.frShot = await shot(win, "tv-side-fr");
  // The title bar names the text's language only when it isn't the one showing: a French channel in French says nothing.
  r.noLanguageNoteForFrench = await js(win, `!document.querySelector("[data-article-lang]")`);

  // Full screen from here: the teleprompter is out of sight, so the subtitles show though they are off.
  let arrived = windowFullScreen(win);
  await js(win, `document.querySelector("[data-tv-fullscreen]").click()`);
  await waitFor(win, `document.fullscreenElement?.matches("[data-tv-stage]")`, "full screen", 10000).catch((e) => (details.fullscreenError = e.message));
  await arrived;
  r.fullscreenSubtitles = await js(win, `Boolean(document.fullscreenElement) && Boolean(document.querySelector("[data-tv-subtitles-box]"))`);
  // The toggle says what is shown, and turns them off for this full screen (the setting stays as it was).
  r.fullscreenTogglePressed = await js(win, `document.querySelector("[data-tv-subtitles]").getAttribute("aria-pressed") === "true" && document.querySelector("[data-tv-subtitles]").title === ${q(en.tv.hideSubtitles)}`);
  await js(win, `document.querySelector("[data-tv-subtitles]").click()`);
  await waitFor(win, `!document.querySelector("[data-tv-subtitles-box]")`, "subtitles off in full screen", 5000).catch((e) => (details.fullscreenToggleError = e.message));
  r.fullscreenToggleHides = await js(win, `Boolean(document.fullscreenElement) && !document.querySelector("[data-tv-subtitles-box]") && document.querySelector("[data-tv-subtitles]").getAttribute("aria-pressed") === "false"`);
  r.fullscreenToggleKeepsSetting = await js(win, `JSON.parse(localStorage.getItem("readr.settings.v1")).tvSideSubtitles !== true`);
  await js(win, `void document.exitFullscreen?.()`); // not awaited: the wait below says when it is out
  await waitFor(win, `!document.fullscreenElement && !document.querySelector("[data-tv-subtitles-box]")`, "out of full screen, subtitles off again", 10000);

  // The reader's settings: hide until hover blurs the translations.
  const hideUntilHover = `[...document.querySelectorAll("[role=switch]")].find((x) => x.parentElement.textContent.includes(${q(en.panel.hideUntilHover)}))`;
  await js(win, `${hideUntilHover}.click()`);
  await waitFor(win, `[...document.querySelectorAll("[data-prompt-translation]")].every((t) => t.classList.contains("readr-blur"))`, "translations blurred");
  r.blurFollowsSetting = true;
  await js(win, `${hideUntilHover}.click()`);
  await waitFor(win, `![...document.querySelectorAll("[data-prompt-translation]")].some((t) => t.classList.contains("readr-blur"))`, "translations clear");
  // The view modes (keys 1–4): Original has no translations; Translation leads with it, the original faint under it.
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "1" }))`);
  await waitFor(win, `document.querySelector("[data-prompt-line=current]") && !document.querySelector("[data-prompt-translation]")`, "Original: no translations");
  r.originalNoTranslations = true;
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "4" }))`);
  await waitFor(win, `document.querySelector("[data-prompt-line=current]")?.firstElementChild?.matches("[data-prompt-translation]")`, "Translation first");
  r.translationLeads = await js(win, `(() => { const l = document.querySelector("[data-prompt-line=current]"); const t = l.firstElementChild, o = l.querySelector("[data-sentence-key]"); return t.textContent === ${q(TRANSLATIONS[FR[3]])} && o.textContent === ${q(FR[3])} && Number(o.style.opacity) < 0.7 && parseFloat(t.style.fontSize) > parseFloat(o.style.fontSize); })()`);
  r.translationModeShot = await shot(win, "tv-side-fr-translation-mode");
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "2" }))`);
  await waitFor(win, `document.querySelector("[data-prompt-line=current]")?.firstElementChild?.matches("[data-sentence-key]")`, "Interlinear again");
  r.currentAnnounced = await js(win, `(() => {
    const a = document.querySelectorAll("[aria-live]");
    const region = document.querySelector("[data-prompt-announcer]");
    const box = region?.getBoundingClientRect();
    return a.length === 1 && a[0] === region && region === window.__announcer && region.getAttribute("aria-live") === "polite"
      && region.textContent === ${q(FR[3])} && box.width <= 1 && box.height <= 1;
  })()`);

  // A word in the current line opens its popup.
  await js(win, `document.querySelector("[data-prompt-line=current] .readr-word").click()`);
  await waitFor(win, `document.querySelector("[data-dictionary-tab]")`, "the word popup");
  r.wordPopup = true;
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  await js(win, `document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await sleep(300);

  // Right-click Add on the current line: one card, with this sentence and its live history row.
  r.selected = await js(win, `(() => {
    const w = [...document.querySelectorAll("[data-prompt-line=current] .readr-word")].find((x) => x.textContent === "ministre");
    const range = document.createRange();
    range.selectNodeContents(w);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return getSelection().toString();
  })()`) === "ministre";
  await sleep(300);
  win.webContents.send("menu:add-card");
  await waitFor(win, `document.querySelector("[data-selection-popup=add-card][data-stage=done]")`, "card added from the teleprompter");
  {
    const db = new DatabaseSync(path.join(userData, "readr.db"), { readOnly: true });
    const card = db.prepare("select c.form, e.sentence, e.live_sentence_id from cards c join card_examples e on e.card_id = c.id where c.form = 'ministre'").get();
    db.close();
    details.card = card;
    r.rightClickAdd = card?.sentence === FR[3] && card.live_sentence_id === frIds[3];
  }
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  await js(win, `getSelection().removeAllRanges()`);

  // Subtitles on the picture: the toggle stays, and is remembered apart from the stacked layout's.
  await js(win, `document.querySelector("[data-tv-subtitles]").click()`);
  await waitFor(win, `document.querySelector("[data-tv-subtitles-box]")`, "subtitles over the picture");
  r.subtitlesRemembered = await js(win, `(() => { const s = JSON.parse(localStorage.getItem("readr.settings.v1")); return s.tvSideSubtitles === true && s.tvSubtitles !== false; })()`);
  await js(win, `document.querySelector("[data-tv-subtitles]").click()`);
  await waitFor(win, `!document.querySelector("[data-tv-subtitles-box]")`, "subtitles off again");

  // "Transcript" swaps the teleprompter for the whole transcript, with Earlier; and back.
  await js(win, `document.querySelector("[data-tv-transcript]").click()`);
  await waitFor(win, `document.querySelector("[data-tv-transcript-scroll] .readr-body")`, "the whole transcript");
  r.transcriptSwaps = await js(win, `!document.querySelector("[data-teleprompter]") && ${FR.map((s) => `document.querySelector("[data-tv-transcript-scroll]").textContent.includes(${q(s)})`).join(" && ")} && Boolean(document.querySelector("[data-tv-transcript-scroll] [data-earlier-control]")) && document.querySelector("[data-tv-transcript]").getAttribute("aria-pressed") === "true"`);
  r.transcriptKeepsPicture = await js(win, `${PLAYING} && Boolean(${VIDEO}.closest("[data-tv-picture-pane]"))`);
  r.transcriptShot = await shot(win, "tv-side-transcript");
  await js(win, `document.querySelector("[data-tv-transcript]").click()`);
  await waitFor(win, `document.querySelector("[data-teleprompter]") && !document.querySelector("[data-tv-transcript-scroll]")`, "the teleprompter again");
  r.teleprompterBack = true;

  // ---------------------------------------------------------------- the layout follows the room the page has
  // Side by side from TELEPROMPTER_FROM (900 px) of content width: the main column, between the side panels.
  const w = (results.breakpoint = {});
  const sidebarShown = `Boolean(document.querySelector("aside[data-sidebar]"))`;
  const rightShown = `Boolean(document.querySelector("[data-radio-language]"))`;
  const panels = async (open) => {
    if ((await js(win, sidebarShown)) !== open) await js(win, `document.querySelector("[data-sidebar-toggle]").click()`);
    if ((await js(win, rightShown)) !== open) await js(win, `document.querySelector(${q(`[data-title-right] button[title="${en.app.readingSettings}"]`)}).click()`);
    await waitFor(win, `${sidebarShown} === ${open} && ${rightShown} === ${open}`, `panels ${open ? "open" : "closed"}`);
    await sleep(400);
  };
  const layoutAt = async (width, open) => {
    await setWidth(win, width);
    await panels(open);
    const content = await js(win, `document.querySelector("main").clientWidth`);
    const side = await js(win, `Boolean(document.querySelector("[data-tv-side]")) && !document.querySelector("[data-tv-sticky]")`);
    const stacked = await js(win, `Boolean(document.querySelector("[data-tv-sticky]")) && !document.querySelector("[data-tv-side]")`);
    const playing = await js(win, `${PLAYING} && Boolean(${VIDEO}.closest("[data-tv-stage]"))`);
    details[`layout${width}${open ? "Open" : "Closed"}`] = { content, side, stacked };
    return { content, side, stacked, playing };
  };
  {
    const x = await layoutAt(1400, true);
    w.open1400 = x.playing && (x.content >= 900 ? x.side : x.stacked);
  }
  {
    const x = await layoutAt(1400, false);
    w.closed1400SideBySide = x.playing && x.content >= 900 && x.side;
  }
  {
    const x = await layoutAt(1100, false);
    w.closed1100SideBySide = x.playing && x.content >= 900 && x.side;
    w.closed1100Shot = await shot(win, "tv-side-1100-panels-closed");
  }

  // Stacked: 1,000 px with both panels open leaves well under 900 px.
  const s = (results.stacked = {});
  {
    const x = await layoutAt(1000, true);
    s.stackedUnder900 = x.content < 900 && x.stacked;
  }
  await sleep(600);
  s.videoStillPlays = await js(win, `${PLAYING} && Boolean(${VIDEO}.closest("[data-tv-sticky] [data-tv-stage]"))`);
  s.subtitlesOnByDefault = await js(win, `document.querySelector("[data-tv-subtitles]").getAttribute("aria-pressed") === "true"`);
  // No overlap: at the top of the page the picture block ends above the transcript's first sentence, inside the page's width.
  await js(win, `document.querySelector("main").scrollTop = 0`);
  await sleep(300);
  const sticky = await js(win, rect("[data-tv-sticky]"));
  const first = await js(win, rect(`[data-sentence-key="0:0"]`));
  const main2 = await js(win, rect("main"));
  details.layout1000 = { sticky, first, main: main2 };
  s.noOverlap = Boolean(first) && first.top >= sticky.bottom - 1 && sticky.right <= main2.right + 1;
  s.noTeleprompter = await js(win, `!document.querySelector("[data-teleprompter]") && !document.querySelector("[data-prompt-line]")`);
  s.stackedShot = await shot(win, "tv-stacked-1000");
  // Full screen from here: the window grows past the side-by-side width, but the layout holds, so the picture stays in full screen.
  arrived = windowFullScreen(win);
  await js(win, `document.querySelector("[data-tv-sticky] [data-tv-fullscreen]").click()`);
  await waitFor(win, `document.fullscreenElement?.matches("[data-tv-sticky] [data-tv-stage]")`, "stacked full screen", 10000).catch((e) => (details.stackedFullscreenError = e.message));
  await arrived;
  await sleep(1000);
  details.stackedFullscreen = await js(win, `({ full: Boolean(document.fullscreenElement), width: window.innerWidth, main: document.querySelector("main").clientWidth })`);
  s.fullscreenHolds = await js(win, `Boolean(document.fullscreenElement?.matches("[data-tv-sticky] [data-tv-stage]")) && Boolean(document.querySelector("[data-tv-sticky]")) && !document.querySelector("[data-tv-side]")`);
  await js(win, `void (document.fullscreenElement && document.exitFullscreen())`);
  await waitFor(win, `!document.fullscreenElement`, "out of stacked full screen", 10000).catch((e) => (details.stackedExitError = e.message));
  await sleep(1000);
  {
    const x = await layoutAt(1400, true);
    s.backSideBySidePlays = x.playing && x.side;
  }

  // ---------------------------------------------------------------- side by side, Arabic
  const a = (results.arabic = {});
  await js(win, `document.querySelector("[data-radio-stop]")?.click()`);
  await js(win, `window.readr.liveStop()`);
  liveSid = null;
  const arIds = seedLiveSentences("ar", AR);
  await playChannel(win, base, { id: "tv-ar", lang: "ar", name: "قناة النغمة" });
  await waitFor(win, `document.querySelector("[data-tv-side]")`, "the Arabic side-by-side layout");
  await sendFinals(win, AR, arIds);
  liveEvent(win, { type: "partial", text: "والآن إلى النشرة الجوية" });
  await waitFor(win, `document.querySelector("[data-prompt-line=current] [data-prompt-translation]")?.textContent === ${q(TRANSLATIONS[AR[3]])}`, "the Arabic line translated");
  await sleep(900);
  a.contentRtl = await js(win, `(() => { const t = document.querySelector("[data-teleprompter]"); return t.lang === "ar" && t.dir === "rtl" && getComputedStyle(document.querySelector("[data-prompt-line=current] [data-sentence-key]")).direction === "rtl"; })()`);
  a.translationLtr = await js(win, `(() => { const t = document.querySelector("[data-prompt-line=current] [data-prompt-translation]"); return t.dir === "ltr" && t.lang === "en" && getComputedStyle(t).direction === "ltr"; })()`);
  a.chromeLtr = await js(win, `getComputedStyle(document.querySelector("[data-tv-transcript]")).direction === "ltr" && getComputedStyle(document.querySelector("[data-tv-side]")).direction === "ltr" && document.querySelector("[data-tv-transcript]").textContent === ${q(en.tv.transcript)}`);
  a.currentIsNewest = await js(win, `document.querySelector("[data-prompt-line=current] [data-sentence-key]").textContent === ${q(AR[3])}`);
  // An Arabic channel while French is showing: the title bar says so, in words.
  a.languageNote = await js(win, `document.querySelector("[data-article-lang]")?.textContent.replace(/[\u2068\u2069]/g, "") === "Reading Arabic"`);
  a.arShot = await shot(win, "tv-side-ar");

  await js(win, `document.querySelector("[data-radio-stop]")?.click()`);
  await js(win, `window.readr.liveStop()`);
}

run()
  .then(() => {
    console.log("TV_DETAILS " + JSON.stringify(details));
    finish(app, "TV_RESULTS", results);
  })
  .catch((err) => {
    console.log("TV_FAILED " + err.message + " " + JSON.stringify(results) + " " + JSON.stringify(details));
    app.exit(1);
  });
