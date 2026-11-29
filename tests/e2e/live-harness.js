// Live radio (network): opens Live Streams › Français, plays franceinfo radio, and
// checks it gets a live transcript (needs the voice server, which runs the speech
// recogniser). Hidden window; screenshots to outDir. READR_CHECK picks another run
// (stations, player, languages, floating, nowplaying, tv, clips). What each run found
// is printed as LIVE_DETAILS; its checks (CHECKS below) go through fixtures' finish,
// so the exit code is 0 only when they all passed.
//
//   npm run build && npx electron tests/e2e/live-harness.js <outDir>

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sleep, js, waitFor: waitForWithin, screenshots, chooseLang, finish } = require("./fixtures");

const args = process.argv.slice(2).filter((a) => !a.endsWith(".js") && a !== ".");
const outDir = path.resolve(args[0] ?? path.join(os.tmpdir(), "readr-live"));
fs.mkdirSync(outDir, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "readr-live-")));
process.env.READR_HIDDEN = "1";
// Its own servers, apart from a running Readr's (8765–8767).
process.env.READR_SIDECAR_PORT ??= "18765";
process.env.READR_TTS_PORT ??= "18766";
process.env.READR_SIDECAR_DIR = path.join(__dirname, "..", "..", "sidecar");
app.dock?.hide();

/** What the run found (data, printed); the checks are derived from it at the end. */
const details = {};
/** Live streams take longer than the app's own pages: 30 s unless said otherwise. */
const waitFor = (win, predicate, label, timeout = 30000) => waitForWithin(win, predicate, label, timeout);
const shot = screenshots(outDir);
/** The radio bar's "● Live", from the chrome's words (English in every language). */
const LIVE = require("../../src/i18n/en.json").radio.live;

async function safeShot(win, name) {
  for (let i = 0; i < 5; i++) {
    try { return await shot(win, name); } catch { await sleep(1000); }
  }
  details[`shot-${name}`] = "failed";
}

const clickText = (selector, text) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.includes(${JSON.stringify(text)}));
  if (!el) return false; el.click(); return true;
})()`;

async function run() {
  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
  await sleep(800);

  if (process.env.READR_CHECK === "stations") return stationChecks(win);
  if (process.env.READR_CHECK === "player") return playerChecks(win);
  if (process.env.READR_CHECK === "languages") return languageChecks(win);
  if (process.env.READR_CHECK === "floating") return floatingChecks(win);
  if (process.env.READR_CHECK === "nowplaying") return nowPlayingChecks(win);
  if (process.env.READR_CHECK === "tv") return tvChecks(win);
  if (process.env.READR_CHECK === "clips") return clipChecks(win);

  // Live Streams › Français lists the saved stations (franceinfo is seeded).
  details.liveGroup = await js(win, `Boolean(document.querySelector("[data-group=live]"))`);
  const stationName = process.env.READR_STATION ?? "franceinfo"; // e.g. READR_STATION="BFM Business" (merged built-in)
  details.liveListed = await js(win, `document.querySelector("[data-group=live]")?.textContent.includes(${JSON.stringify(stationName)})`);
  await safeShot(win, "0-live-streams");
  const openStationRow = (title) => js(win, `(() => { const b = [...document.querySelectorAll("[data-group=live] button")].find((e) => e.textContent.includes(${JSON.stringify(title)})); if (!b) return false; b.click(); return true; })()`);
  const sentences = () => js(win, `document.querySelectorAll(".readr-sentence").length`);

  // Radio: the stream plays in Readr's window and its transcript fills in.
  details.radioClicked = await openStationRow(stationName);
  await waitFor(win, `document.querySelector("[data-radio-status]")?.textContent.includes(${JSON.stringify(LIVE)})`, "radio playing", 60000).catch((e) => (details.radioError = e.message));
  await waitFor(win, `document.querySelectorAll(".readr-sentence").length >= 2`, "radio transcript", 150000).catch((e) => (details.radioTranscriptError = e.message));
  details.radioSentences = await sentences();
  details.radioText = await js(win, `[...document.querySelectorAll(".readr-sentence")].slice(0, 3).map((s) => s.textContent).join(" | ")`);
  details.radioPartial = await js(win, `document.querySelector("[data-live-partial]")?.textContent ?? null`);
  await safeShot(win, "1-radio");
}

// A card made from a live sentence keeps a short Opus clip of it (READR_CHECK=clips).
// Plays READR_STATION (default BFM Business), waits for 2 finished segments, adds a card from the
// second via IPC, and reads the example back from the database.
async function clipChecks(win) {
  const r = (details.clips = {});
  const stationName = process.env.READR_STATION ?? "BFM Business";
  await js(win, `(() => { window.__finals = []; window.readr.onLiveEvent((e) => { if (e.type === "final") window.__finals.push(e.cues); }); })()`);
  const b = await js(win, `(() => { const b = [...document.querySelectorAll("[data-group=live] button")].find((e) => e.textContent.includes(${JSON.stringify(stationName)})); if (!b) return false; b.click(); return true; })()`);
  r.stationClicked = b;
  await waitFor(win, `window.__finals.length >= 2`, "two finished segments", 240000).catch((e) => (r.finalsError = e.message));
  const second = await js(win, `window.__finals[1]?.[0] ?? null`);
  r.second = second && { text: second.text.slice(0, 80), id: second.id };
  r.rendered = await js(win, `document.querySelectorAll(".readr-sentence").length`);
  if (second?.id) {
    const added = await js(win, `window.readr.cardsAdd({ lang: "fr", form: "clipcheck", translation: "", definition: null, example: { sentence: ${JSON.stringify(second.text)}, sentenceTranslation: null, sourceKind: "radio", sourceId: null, sourceTitle: ${JSON.stringify(stationName)}, sourceUrl: null, liveSentenceId: ${JSON.stringify(second.id)} } })`);
    r.added = added && { created: added.created, clip: added.clip };
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(path.join(app.getPath("userData"), "readr.db"), { readOnly: true });
    const row = db.prepare("select e.clip, e.live_sentence_id, s.text from card_examples e join live_sentences s on s.id = e.live_sentence_id where e.live_sentence_id = ?").get(second.id);
    const session = db.prepare("select s.kind, s.station_name from live_sessions s join live_sentences t on t.session_id = s.id where t.id = ?").get(second.id);
    db.close();
    const clip = row?.clip ? Buffer.from(row.clip) : null;
    r.clipBytes = clip?.length ?? 0;
    r.clipMagic = clip ? clip.subarray(0, 4).toString("latin1") : null;
    r.session = session ?? null;
    if (clip && process.env.READR_CLIP_OUT) fs.writeFileSync(process.env.READR_CLIP_OUT, clip);
    // A clip is at most 12 s of Opus at 24 kb/s (VBR: busy audio runs ~27 kb/s), about 36-42 KB with the Ogg
    // pages; the bound allows 32 kb/s. (The plan's 20 KB holds only ~6 s.)
    r.ok = added?.clip === "saved" && r.clipMagic === "OggS" && r.clipBytes >= 1024 && r.clipBytes <= 48 * 1024;
  }
  await js(win, `document.querySelector("[data-radio-stop]")?.click()`);
  await js(win, `window.readr.liveStop()`);
  // Stopping ends the session in the live history (liveStop resolves once it has).
  if (second?.id) {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(path.join(app.getPath("userData"), "readr.db"), { readOnly: true });
    r.openSessions = db.prepare("select count(*) as n from live_sessions where ended_at is null").get().n;
    db.close();
    r.ok = r.ok && r.openSessions === 0;
  }
}

// Any saved station plays and gets captions. Stations are saved (so main knows
// them), then opened by pasting their address into the sidebar, as a user would.
//   READR_CHECK=stations [READR_ONLY=http,nocors,hls,arabic,switch,ffmpeg]
const STATIONS = [
  { key: "http", lang: "fr", name: "RFI Monde (http)", url: "http://live02.rfi.fr/rfimonde-64.mp3", languages: ["fr"], codec: "MP3" },
  { key: "nocors", lang: "en", name: "Slow English FM (no CORS)", url: "https://slowenglish.fm/live.mp3", languages: ["en"], codec: "MP3" },
  { key: "hls", lang: "ar", name: "Al Jazeera Voice (HLS)", url: "https://live-hls-audio-web-aja.getaj.net/VOICE-AJA/01.m3u8", languages: ["ar"], codec: "AAC" },
  { key: "arabic", lang: "ar", name: "Monte Carlo Doualiya", url: "https://montecarlodoualiya128k.ice.infomaniak.ch/mc-doualiya.mp3", languages: ["ar"], codec: "MP3" },
];
const station = (st) => ({ id: `check-${st.key}`, name: st.name, url: st.url, homepage: "", favicon: "", country: "", countrycode: "", tags: [], bitrate: 0, hls: false, languages: st.languages, codec: st.codec });
const sentences = (win) => js(win, `document.querySelectorAll(".readr-sentence").length`);
const sentenceText = (win) => js(win, `[...document.querySelectorAll(".readr-sentence")].slice(0, 3).map((s) => s.textContent)`);

async function openAddress(win, url) {
  await js(win, clickText("button", "Add article"));
  await sleep(300);
  await js(win, `(() => { const i = document.querySelector("input[placeholder^='Paste']"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ${JSON.stringify(url)}); i.dispatchEvent(new Event("input", { bubbles: true })); i.form.requestSubmit(); })()`);
}

async function openStation(win, st, r) {
  await js(win, `window.readr.saveStation(${JSON.stringify(station(st))}, ${JSON.stringify(st.lang)})`);
  await openAddress(win, st.url);
  await waitFor(win, `document.querySelector("[data-radio-status]")?.textContent.includes(${JSON.stringify(LIVE)})`, `${st.name} playing`, 60000).catch((e) => (r.playError = e.message));
}

async function cleanUp(win) {
  for (const st of STATIONS) await js(win, `window.readr.removeStation(${JSON.stringify(`check-${st.key}`)})`);
  await js(win, `window.readr.liveStop()`);
}

// Wait for speech to be ongoing, then check the preview paragraph.
async function previewChecks(win, lang, shoot) {
  const out = {};
  const probe = `(() => {
    const p = document.querySelector("[data-live-preview]");
    if (!p) return null;
    const cs = getComputedStyle(p);
    const sentence = document.querySelector(".readr-sentence");
    return { waiting: p.hasAttribute("data-live-waiting"), text: p.textContent.slice(0, 60), inTranscript: Boolean(p.closest(".readr-body")), fontStyle: cs.fontStyle, dir: p.getAttribute("dir"), opacity: cs.opacity, fontSize: cs.fontSize, sentenceFontSize: sentence ? getComputedStyle(sentence.parentElement).fontSize : null, fontFamily: cs.fontFamily.slice(0, 40) };
  })()`;
  const start = Date.now();
  while (Date.now() - start < 120000) {
    const v = await js(win, probe);
    if (v && !v.waiting && v.text.length > 8) {
      out.preview = v;
      if (shoot) await safeShot(win, "radio-arabic-preview");
      break;
    }
    await sleep(300);
  }
  out.found = Boolean(out.preview);
  return out;
}

// Open station A, then B: exactly one <audio> may be playing, and it is B's.
async function switchCheck(win) {
  const [a, b] = [STATIONS[0], STATIONS[3]];
  const r = (details.switch = { from: a.url, to: b.url });
  for (const st of [a, b]) {
    await openStation(win, st, r);
    await sleep(3000);
  }
  r.audios = await js(win, `[...document.querySelectorAll("audio")].map((a) => ({ src: a.getAttribute("src"), playing: !a.paused && a.currentTime > 0 }))`);
  r.status = await js(win, `document.querySelector("[data-radio-status]")?.textContent ?? null`);
  r.title = await js(win, `document.querySelector("h1")?.textContent ?? null`);
  r.ok = r.audios.filter((x) => x.playing).length === 1 && r.audios.every((x) => !x.playing || x.src === b.url) && Boolean(r.status?.includes(LIVE));
  await cleanUp(win);
}

// Electron's page loads cross-origin media even without CORS headers, so the
// fallback can't be provoked by a real station here. This drives the main-process
// half: the page's own tap is silenced (audio paused) and ffmpeg decodes the stream.
async function ffmpegCheck(win) {
  const st = STATIONS[1];
  const r = (details.ffmpeg = { name: st.name, url: st.url });
  await openStation(win, st, r);
  await js(win, `document.querySelector("audio").pause(); window.__readrRadio.toFfmpeg()`);
  await waitFor(win, `document.querySelectorAll(".readr-sentence").length >= 2`, "ffmpeg transcript", 150000).catch((e) => (r.transcriptError = e.message));
  r.sentences = await sentences(win);
  r.text = await sentenceText(win);
  // Pausing in ffmpeg mode pauses the captions: no new sentences while paused.
  await js(win, `window.__readrRadio.pause()`);
  await sleep(3000);
  const before = await sentences(win);
  await sleep(20000);
  r.pauseStopsFinals = (await sentences(win)) === before;
  // An address that isn't a saved station is refused.
  r.refused = await js(win, `new Promise((res) => { const off = window.readr.onLiveEvent((e) => { if (e.type === "error") { off(); res(e.message); } }); window.readr.liveStart("en", "ffmpeg", "file:///etc/hosts"); setTimeout(() => res(null), 3000); })`);
  await cleanUp(win);
}

async function stationChecks(win) {
  if (process.env.READR_ONLY === "switch") return switchCheck(win);
  if (process.env.READR_ONLY === "ffmpeg") return ffmpegCheck(win);
  const only = process.env.READR_ONLY;
  for (const st of STATIONS.filter((x) => !only || only.split(",").includes(x.key))) {
    const r = (details[st.key] = { name: st.name, url: st.url });
    await openStation(win, st, r);
    r.status = await js(win, `document.querySelector("[data-radio-status]")?.textContent ?? null`);
    r.crossOrigin = await js(win, `document.querySelector("audio")?.getAttribute("crossorigin")`);
    await waitFor(win, `document.querySelectorAll(".readr-sentence").length >= 2`, "transcript", 150000).catch((e) => (r.transcriptError = e.message));
    r.sentences = await sentences(win);
    r.text = await sentenceText(win);
    if (st.lang === "ar" && r.text.length) {
      r.translation = await js(win, `window.readr.translate(${JSON.stringify(`check-${st.key}`)}, ${JSON.stringify(r.text)}, "ar", "en")`).catch((e) => String(e));
      await sleep(1500);
      r.translationInPage = await js(win, `${JSON.stringify(Object.values(typeof r.translation === "object" ? r.translation : {}).slice(0, 1))}.every((t) => document.body.innerText.includes(t))`);
    }
    await safeShot(win, `station-${st.key}`);
    await cleanUp(win);
  }
}

// French and Arabic end to end: transcript in the station's language, translation
// in the chosen target (set through the station's "Translate into" select, so it
// goes through the app's own settings path), Arabic right-to-left, and a word
// lookup in the Arabic transcript that never opens empty.
//   READR_CHECK=languages [READR_ONLY=fr,ar]
async function chooseTarget(win, target) {
  await js(win, `(() => { const s = document.querySelector("[data-radio-target]"); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(s, ${JSON.stringify(target)}); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
}

// Sentences with the translation lines drawn under them (interlinear view).
const blocks = (win) => js(win, `[...document.querySelectorAll(".readr-sentence")].slice(0, 4).map((s) => ({ text: s.textContent, block: s.parentElement.parentElement.innerText.slice(0, 400) }))`);

async function languageChecks(win) {
  const only = (process.env.READR_ONLY ?? "fr,ar").split(",");
  const fr = STATIONS[0];
  const ar = STATIONS[3];
  const runStation = async (st, targets, key) => {
    const r = (details[key] = { name: st.name, url: st.url });
    await openStation(win, st, r);
    await waitFor(win, `document.querySelectorAll(".readr-sentence").length >= 2`, "transcript", 240000).catch((e) => (r.transcriptError = e.message));
    r.dir = await js(win, `document.querySelector(".readr-body")?.getAttribute("dir")`);
    r.sentences = await sentences(win);
    r.byTarget = {};
    for (const tgt of targets) {
      await chooseTarget(win, tgt);
      await sleep(500);
      const t = (r.byTarget[tgt] = {});
      await waitFor(win, `document.querySelector("[data-radio-target]").value === ${JSON.stringify(tgt)}`, "target set", 5000).catch((e) => (t.error = e.message));
      // Translation lines arrive after the "…" placeholder.
      await waitFor(win, `[...document.querySelectorAll(".readr-sentence")].slice(0, 2).every((s) => { const b = s.parentElement.parentElement.innerText; return b.replace(s.textContent, "").replace(/[…\\s]/g, "").length > 3; })`, `${tgt} translation`, 150000).catch((e) => (t.translationError = e.message));
      t.blocks = await blocks(win);
      t.api = await js(win, `window.readr.translate(${JSON.stringify(`check-${st.key}`)}, ${JSON.stringify(t.blocks.slice(0, 2).map((b) => b.text))}, ${JSON.stringify(st.lang)}, ${JSON.stringify(tgt)})`).catch((e) => String(e));
      await safeShot(win, `lang-${st.key}-${tgt}`);
    }
    return r;
  };

  if (only.includes("fr")) {
    await runStation(fr, ["en", "de"], "french");
    await cleanUp(win);
  }
  if (only.includes("ar")) {
    const r = await runStation(ar, ["en"], "arabic");
    // Word lookup in the Arabic transcript.
    const l = (r.lookup = {});
    await js(win, `(() => { const w = [...document.querySelectorAll(".readr-word")].find((e) => /^[\\u0600-\\u06FF]{3,}$/.test(e.textContent)); window.__pickedWord = w.textContent; w.click(); })()`);
    l.word = await js(win, `window.__pickedWord`);
    await waitFor(win, `document.querySelector("[role=dialog]")`, "popup", 5000).catch((e) => (l.popupError = e.message));
    const start = Date.now();
    while (Date.now() - start < 180000) {
      l.text = await js(win, `document.querySelector("[role=dialog]")?.innerText ?? ""`);
      if (l.text && (await js(win, `!document.querySelector("[role=dialog] .readr-shimmer")`))) break;
      await sleep(1000);
    }
    l.waitedMs = Date.now() - start;
    l.api = await js(win, `window.readr.lookup(${JSON.stringify(l.word)}, "", "ar", "en")`).then((x) => ({ dictionary: x.dictionary, senses: x.senses.length, mtGloss: x.mtGloss, firstSense: x.senses[0]?.glosses?.[0] ?? null })).catch((e) => String(e));
    l.nonEmpty = Boolean(l.text && l.text.trim().length > l.word.length) && Boolean(l.api?.senses || l.api?.mtGloss);
    await safeShot(win, "lang-ar-lookup");
    await cleanUp(win);
  }
}

// The radio keeps playing while something else is read, and live updates redraw
// only the player bar and the transcript footer.
//   READR_CHECK=player [READR_ARTICLE=<address>]
async function playerChecks(win) {
  const r = (details.player = {});
  const bar = (q) => js(win, `document.querySelector("[data-radio-bar] ${q}")?.textContent ?? null`);
  const audioState = () => js(win, `[...document.querySelectorAll("audio")].map((a) => ({ src: a.getAttribute("src"), paused: a.paused, t: a.currentTime }))`);
  const click = (sel) => js(win, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
  const sentenceCount = () => js(win, `document.querySelectorAll(".readr-sentence").length`);

  r.noBarAtStart = await js(win, `!document.querySelector("[data-radio-bar]")`);
  await js(win, `(() => { const b = [...document.querySelectorAll("[data-group=live] button")].find((e) => e.textContent.includes("franceinfo")); b.click(); })()`);
  await waitFor(win, `document.querySelector("[data-radio-bar] [data-radio-status]")?.textContent.includes(${JSON.stringify(LIVE)})`, "radio playing", 60000).catch((e) => (r.playError = e.message));
  await waitFor(win, `document.querySelectorAll(".readr-sentence").length >= 2`, "radio transcript", 150000).catch((e) => (r.transcriptError = e.message));

  // Radio panel: station settings, none of an article's fields.
  r.panel = await js(win, `(() => { const p = document.querySelector("[data-radio-panel]"); if (!p) return null; return { sections: [...p.querySelectorAll("div")].filter((d) => d.style.letterSpacing === "0.08em").map((d) => d.textContent), window: [...p.querySelectorAll("[data-radio-window] button")].map((b) => b.textContent) }; })()`);
  r.asideHasArticleFields = await js(win, `/Read time|Published|Author|Progress/i.test(document.querySelector("aside").innerText)`);
  r.langSelect = await js(win, `document.querySelector("[data-radio-language]")?.value ?? null`);
  r.targetSelect = await js(win, `document.querySelector("[data-radio-target]")?.value ?? null`);
  await safeShot(win, "radio-1-transcript");

  // Floating subtitles: the words being heard are the transcript's last paragraph.
  r.french = await previewChecks(win, "fr");
  r.liveFooterGone = await js(win, `!document.querySelector("[data-live-partial]")`);
  r.barPartialHiddenOnTranscript = await js(win, `!document.querySelector("[data-bar-partial]")`);

  // Count renders over 10 s of live updates.
  await js(win, `window.__readrRenders = {}; window.__partials = 0; void window.readr.onLiveEvent((e) => { if (e.type === "partial") window.__partials++; })`);
  await sleep(10000);
  r.renders10s = await js(win, `({ ...window.__readrRenders, partialEvents: window.__partials })`);

  // Open an article while the station plays (and time how long the click takes to show it).
  const before = { sentences: await sentenceCount(), audio: await audioState() };
  r.before = before;
  const t0 = Date.now();
  await openAddress(win, process.env.READR_ARTICLE ?? "https://fr.wikipedia.org/wiki/Radio_France");
  await waitFor(win, `document.querySelector("h1") && !document.querySelector("[data-radio-panel]") && !document.querySelector("[data-live-preview]")`, "article open", 60000).catch((e) => (r.articleError = e.message));
  r.openMs = Date.now() - t0;
  r.articleTitle = await js(win, `document.querySelector("h1")?.textContent ?? null`);
  r.barOnArticle = await js(win, `Boolean(document.querySelector("[data-radio-bar]"))`);
  r.openTranscriptButton = await js(win, `Boolean(document.querySelector("[data-open-transcript]"))`);
  r.panelOnArticle = await js(win, `document.querySelector("aside")?.innerText.includes("Read time") ?? false`);
  const a1 = await audioState();
  await sleep(1000);
  await safeShot(win, "radio-2-article-with-bar");
  await sleep(30000);
  const a2 = await audioState();
  r.audioWhileArticle = { first: a1, later: a2, stillPlaying: a2.length === 1 && !a2[0].paused && a2[0].t > a1[0].t + 15, sameSource: a2[0]?.src === before.audio[0]?.src };
  r.barPartialWhileArticle = await bar("[data-bar-partial]");
  r.barStatus = await bar("[data-radio-status]");

  // Back to the transcript: it kept growing while the article was open.
  await click("[data-open-transcript]");
  await waitFor(win, `document.querySelector("[data-radio-panel]")`, "transcript reopened").catch((e) => (r.reopenError = e.message));
  r.after = { sentences: await sentenceCount() };
  r.transcriptGrew = r.after.sentences > before.sentences;
  r.openTranscriptHiddenOnTranscript = await js(win, `!document.querySelector("[data-open-transcript]")`);

  // Keep-the-last: a window choice sticks; Unlimited draws only blocks near the viewport.
  await js(win, `[...document.querySelectorAll("[data-radio-window] button")].find((b) => b.textContent === "Unlimited").click()`);
  await sleep(500);
  r.unlimitedRendered = await sentenceCount();
  r.savedWindow = await js(win, `JSON.parse(localStorage.getItem("readr.settings.v1")).liveWindowMinutes`);

  // Pause/play from the bar, then stop.
  await click("[data-radio-toggle]");
  await sleep(500);
  r.pausedFromBar = (await audioState())[0]?.paused === true;
  await click("[data-radio-toggle]");
  await sleep(1500);
  r.playedFromBar = (await audioState())[0]?.paused === false;
  await click("[data-radio-stop]");
  await sleep(500);
  r.stopped = await js(win, `!document.querySelector("[data-radio-bar]") && document.querySelectorAll("audio").length === 0`);
  await js(win, `window.readr.liveStop()`);

  // An Arabic station: right-to-left, upright, readable.
  await chooseLang(win, "ar");
  await sleep(300);
  await js(win, `[...document.querySelectorAll("[data-group=live] button")].find((b) => b.textContent.includes("مونت")).click()`);
  await waitFor(win, `document.querySelector("[data-radio-bar] [data-radio-status]")?.textContent.includes("مباشر") || document.querySelector("[data-radio-bar] [data-radio-status]")?.textContent.startsWith("●")`, "arabic radio playing", 60000).catch((e) => (r.arPlayError = e.message));
  r.arabic = await previewChecks(win, "ar", true);
  await click("[data-radio-stop]");
  await js(win, `window.readr.liveStop()`);
}

// The floating player: opens from the radio bar (invisible here), follows the
// radio while the main window is minimised, looks words up on click, saves them.
//   READR_CHECK=floating
async function floatingChecks(win) {
  const r = (details.floating = {});
  const audioState = () => js(win, `[...document.querySelectorAll("audio")].map((a) => ({ paused: a.paused, t: a.currentTime }))`);
  const flWin = () => BrowserWindow.getAllWindows().find((w) => w !== win && !w.isDestroyed());
  const fl = (code) => js(flWin(), code);
  const flWait = (pred, label, t) => waitFor(flWin(), pred, label, t);

  await js(win, `(() => { const b = [...document.querySelectorAll("[data-group=live] button")].find((e) => e.textContent.includes("franceinfo")); b.click(); })()`);
  await waitFor(win, `document.querySelector("[data-radio-bar] [data-radio-status]")?.textContent.includes(${JSON.stringify(LIVE)})`, "radio playing", 60000).catch((e) => (r.playError = e.message));
  await waitFor(win, `document.querySelectorAll(".readr-sentence").length >= 2`, "radio transcript", 150000).catch((e) => (r.transcriptError = e.message));

  // Pop out.
  r.popoutButton = await js(win, `Boolean(document.querySelector("[data-radio-popout]"))`);
  await js(win, `document.querySelector("[data-radio-popout]").click()`);
  for (let i = 0; i < 100 && !flWin(); i++) await sleep(100);
  const w = flWin();
  r.opened = Boolean(w);
  if (!w) return;
  await new Promise((res) => (w.webContents.isLoading() ? w.webContents.once("did-finish-load", res) : res()));
  const b = w.getBounds();
  r.window = { opacity: w.getOpacity(), visible: w.isVisible(), alwaysOnTop: w.isAlwaysOnTop(), size: [b.width, b.height], minSize: w.getMinimumSize(), onAllWorkspaces: w.isVisibleOnAllWorkspaces(), resizable: w.isResizable() };
  await flWait(`document.querySelectorAll("[data-fl-sentence]").length >= 1`, "floating sentences", 60000).catch((e) => (r.sentencesError = e.message));
  r.title = await fl(`document.querySelector("[data-fl-title]")?.textContent`);
  r.header = await fl(`["[data-fl-toggle]","[data-fl-translation]","[data-fl-open]","[data-fl-close]"].map((q) => Boolean(document.querySelector(q)))`);
  await flWait(`document.querySelector("[data-fl-translation-line]")`, "floating translation", 40000).catch((e) => (r.translationError = e.message));
  r.translationLine = await fl(`document.querySelector("[data-fl-translation-line]")?.textContent ?? null`);
  r.noHoverTip = await fl(`!document.querySelector("[data-fl-tip]")`);
  await safeShot(w, "floating-1-opened");

  // Minimise the main window: the radio and the floating transcript carry on.
  win.minimize();
  await sleep(500);
  r.mainMinimized = win.isMinimized();
  const a1 = await audioState();
  const flTexts = () => fl(`[...document.querySelectorAll("[data-fl-sentence] > div:first-child")].map((d) => d.textContent)`);
  const t1 = await flTexts();
  await js(win, `window.__readrRenders = {}`);
  await fl(`window.__readrRenders = {}`);
  const start = Date.now();
  let grew = false;
  while (Date.now() - start < 60000) {
    await sleep(2000);
    const t = await flTexts();
    if (t.at(-1) !== t1.at(-1)) { grew = true; break; }
  }
  await sleep(8000);
  r.transcriptAdvancedWhileMinimised = grew;
  const a2 = await audioState();
  r.audioWhileMinimised = { first: a1, later: a2, stillPlaying: a2.length === 1 && !a2[0].paused && a2[0].t > a1[0].t + 3 };
  r.mainRendersWhileOpen = await js(win, `({ ...window.__readrRenders })`);
  r.floatingRenders = await fl(`({ ...window.__readrRenders })`);
  win.restore();
  win.setOpacity(0);
  await sleep(300);
  r.mainWindowStillInvisible = win.getOpacity() === 0;

  // Click a word.
  r.sentencesShown = (await flTexts()).length;
  await fl(`(() => { const w = [...[...document.querySelectorAll("[data-fl-sentence]")].at(-1).querySelectorAll("[data-fl-word]")].find((e) => e.textContent.length > 4); window.__pickedWord = w.textContent; w.click(); })()`);
  await flWait(`document.querySelector("[data-fl-tip]")`, "tooltip", 5000).catch((e) => (r.tipError = e.message));
  await flWait(`document.querySelector("[data-fl-tip-gloss]")?.textContent && document.querySelector("[data-fl-tip-gloss]").textContent !== "…"`, "gloss", 30000).catch((e) => (r.glossError = e.message));
  r.tip = await fl(`({ picked: window.__pickedWord, word: document.querySelector("[data-fl-tip-word]")?.textContent, gloss: document.querySelector("[data-fl-tip-gloss]")?.textContent, save: Boolean(document.querySelector("[data-fl-save]")), more: Boolean(document.querySelector("[data-fl-more]")) })`);
  await safeShot(w, "floating-2-tooltip");

  // Save: a card appears, and the word is underlined in the mini transcript.
  const cardsOf = () => js(win, `window.readr.cardsList("fr")`); // franceinfo is French
  const vocabBefore = (await cardsOf()).length;
  await fl(`document.querySelector("[data-fl-save]").click()`);
  await sleep(1500);
  const after = await cardsOf();
  r.vocabAdded = after.length === vocabBefore + 1;
  const last = [...after].sort((a, b) => b.createdAt - a.createdAt)[0];
  r.vocabEntry = last && { id: last.id, form: last.form, translation: last.translation };
  r.savedUnderline = await fl(`document.querySelectorAll("[data-fl-word][data-saved]").length`);
  r.saveButtonText = await fl(`document.querySelector("[data-fl-save]")?.textContent`);
  await safeShot(w, "floating-3-saved");
  await fl(`document.querySelector("[data-fl-tip]").previousElementSibling.click()`);

  // Translation toggle and play/pause go through the main window.
  const mode = () => js(win, `JSON.parse(localStorage.getItem("readr.settings.v1")).viewMode`);
  r.modeBefore = await mode();
  await fl(`document.querySelector("[data-fl-translation]").click()`);
  await sleep(800);
  r.modeAfterToggle = await mode();
  r.translationHiddenInFloating = await fl(`!document.querySelector("[data-fl-translation-line]")`);
  await fl(`document.querySelector("[data-fl-translation]").click()`);
  await sleep(800);
  r.modeRestored = await mode();
  await fl(`document.querySelector("[data-fl-toggle]").click()`);
  await sleep(800);
  r.pausedFromFloating = (await audioState())[0]?.paused === true;
  await fl(`document.querySelector("[data-fl-toggle]").click()`);
  await sleep(1500);
  r.playedFromFloating = (await audioState())[0]?.paused === false;

  // More: the full entry opens in the main window.
  await fl(`[...[...document.querySelectorAll("[data-fl-sentence]")].at(-1).querySelectorAll("[data-fl-word]")].find((e) => e.textContent.length > 4).click()`);
  await flWait(`document.querySelector("[data-fl-more]")`, "tooltip again", 5000).catch(() => undefined);
  await fl(`document.querySelector("[data-fl-more]").click()`);
  await sleep(1500);
  r.moreOpensDialogInMain = await js(win, `Boolean(document.querySelector("[role=dialog]"))`);
  await js(win, `document.querySelector("[role=dialog]")?.previousElementSibling?.click()`);

  // Close: the radio goes on in the main window's bar; the position was remembered.
  await fl(`document.querySelector("[data-fl-close]").click()`);
  await sleep(1000);
  r.closed = !flWin();
  r.barAfterClose = await js(win, `Boolean(document.querySelector("[data-radio-bar]"))`);
  r.audioAfterClose = (await audioState())[0]?.paused === false;
  r.boundsSaved = fs.existsSync(path.join(app.getPath("userData"), "floating.json"));

  // Reopen; stopping the radio closes it.
  await js(win, `document.querySelector("[data-radio-popout]").click()`);
  for (let i = 0; i < 50 && !flWin(); i++) await sleep(100);
  r.reopened = Boolean(flWin());
  r.reopenedOpacity = flWin()?.getOpacity();
  r.reopenedBounds = flWin()?.getBounds();
  await js(win, `document.querySelector("[data-radio-stop]").click()`);
  await sleep(1000);
  r.closedWhenRadioStopped = !flWin();
  if (r.vocabAdded && r.vocabEntry) await js(win, `window.readr.cardsDelete(${JSON.stringify(r.vocabEntry.id)})`);
  await js(win, `window.readr.liveStop()`);
}

// Read-aloud and radio never play at once, and the floating window follows whichever is.
//   READR_CHECK=nowplaying [READR_ARTICLE=<address>]
async function nowPlayingChecks(win) {
  const r = (details.nowPlaying = {});
  const audioPaused = () => js(win, `[...document.querySelectorAll("audio")].map((a) => a.paused)`);
  const flWin = () => BrowserWindow.getAllWindows().find((w) => w !== win && !w.isDestroyed());
  const flTitle = () => js(flWin(), `document.querySelector("[data-fl-title]")?.textContent ?? null`);
  await js(win, `[...document.querySelectorAll("[data-group=live] button")].find((e) => e.textContent.includes("franceinfo")).click()`);
  await waitFor(win, `document.querySelector("[data-radio-bar] [data-radio-status]")?.textContent.includes(${JSON.stringify(LIVE)})`, "radio playing", 60000).catch((e) => (r.playError = e.message));
  await openAddress(win, process.env.READR_ARTICLE ?? "https://fr.wikipedia.org/wiki/Radio_France");
  await waitFor(win, `document.querySelector("h1") && !document.querySelector("[data-radio-panel]")`, "article open", 60000).catch((e) => (r.articleError = e.message));
  // Listen pauses the station.
  await js(win, clickText("button", "Listen"));
  await waitFor(win, `document.querySelector("[data-reader-bar]") && document.querySelector("[data-reader-toggle]")?.title === "Pause"`, "reading", 90000).catch((e) => (r.readError = e.message));
  r.radioPausedByReading = (await audioPaused()).every(Boolean);
  await js(win, `document.querySelector("[data-reader-popout]").click()`);
  for (let i = 0; i < 100 && !flWin(); i++) await sleep(100);
  flWin()?.setIgnoreMouseEvents(true);
  await waitFor(flWin(), `document.querySelector("[data-fl-current]")`, "floating article", 15000).catch((e) => (r.floatingError = e.message));
  r.floatingTitle = await flTitle();
  const c1 = await js(flWin(), `document.querySelector("[data-fl-counter]")?.textContent`);
  await js(flWin(), `document.querySelector("[data-fl-next]").click()`);
  await waitFor(flWin(), `document.querySelector("[data-fl-counter]")?.textContent !== ${JSON.stringify(c1)}`, "next sentence", 20000).catch((e) => (r.nextError = e.message));
  await safeShot(flWin(), "nowplaying-1-article");
  // Resuming the station ends the reading; the window switches to the station.
  await js(win, `document.querySelector("[data-radio-toggle]").click()`);
  await waitFor(win, `!document.querySelector("[data-reader-bar]")`, "reading ended", 10000).catch((e) => (r.readerStillThere = e.message));
  await waitFor(flWin(), `document.querySelector("[data-fl-title]")?.textContent.includes("franceinfo")`, "floating radio", 15000).catch((e) => (r.floatingRadioError = e.message));
  r.radioPlaying = (await audioPaused()).some((p) => !p);
  r.floatingTitleAfter = await flTitle();
  await safeShot(flWin(), "nowplaying-2-radio");
  await js(win, `document.querySelector("[data-radio-stop]").click()`);
  await sleep(1000);
  r.closed = !flWin();
  await js(win, `window.readr.liveStop()`);
}

// Live TV: built-in channels in the sidebar's Live TV group, the picture with dual
// subtitles, the transcript below, audio only while the window is hidden, radio
// stopping TV, and Find channels. Hidden window throughout.
//   READR_CHECK=tv [READR_ONLY=france24,asharq,hide,radio,finder,channels] [READR_TV_TARGET=en]
async function tvChecks(win) {
  const only = (process.env.READR_ONLY ?? "france24,asharq,hide,radio,finder").split(",");
  const r = (details.tv = {});
  const videos = () => js(win, `[...document.querySelectorAll("video")].map((v) => ({ src: v.getAttribute("src"), paused: v.paused, t: Math.round(v.currentTime), w: v.videoWidth, h: v.videoHeight, audioOnly: v.hasAttribute("data-audio-only"), inStage: Boolean(v.closest("[data-tv-stage]")) }))`);
  const subtitle = () => js(win, `(() => { const o = document.querySelector("[data-tv-subtitle-original]"); const t = document.querySelector("[data-tv-subtitle-translation]"); return o && { original: o.textContent, final: o.hasAttribute("data-final"), dir: o.getAttribute("dir"), opacity: getComputedStyle(o).opacity, translation: t?.textContent ?? null }; })()`);
  const setLang = async (l) => {
    await chooseLang(win, l);
    await sleep(400);
  };
  const openChannel = (name) => js(win, `(() => { const b = [...document.querySelectorAll("[data-group=tv] button")].find((e) => e.textContent.trim().replace(/\\s+/g, " ") === ${JSON.stringify(name)}); if (!b) return false; b.click(); return true; })()`);
  const playingVideo = `[...document.querySelectorAll("video")].some((v) => !v.paused && v.currentTime > 1 && v.videoWidth > 0)`;

  // The sidebar: Articles, Live TV, Radio, in that order; built-in channels listed.
  r.groupsInOrder = await js(win, `(() => { const g = ["articles", "tv", "live"].map((k) => document.querySelector("[data-group=" + k + "]")); return g.every(Boolean) && Boolean(g[0].compareDocumentPosition(g[1]) & 4) && Boolean(g[1].compareDocumentPosition(g[2]) & 4); })()`);
  r.frenchChannels = await js(win, `[...document.querySelectorAll("[data-group=tv] button")].map((b) => b.textContent.trim()).filter(Boolean)`);
  r.savedChannels = (await js(win, `window.readr.channels()`)).map((c) => `${c.lang}:${c.name}`);

  const watch = async (name, lang, key, { shotName, target } = {}) => {
    const c = (r[key] = { name });
    c.clicked = await openChannel(name);
    await waitFor(win, playingVideo, `${name} video`, 60000).catch((e) => (c.playError = e.message));
    c.video = await videos();
    // A wide window shows the teleprompter beside the picture, with on-video subtitles off: they are
    // turned on here so the subtitle checks below still run.
    c.sideBySide = await js(win, `Boolean(document.querySelector("[data-tv-side]"))`);
    if (c.sideBySide && (await js(win, `document.querySelector("[data-tv-subtitles]")?.getAttribute("aria-pressed") === "false"`))) await js(win, `document.querySelector("[data-tv-subtitles]").click()`);
    await waitFor(win, `document.querySelectorAll(".readr-sentence").length >= 2`, `${name} transcript`, 180000).catch((e) => (c.transcriptError = e.message));
    c.sentences = await js(win, `document.querySelectorAll(".readr-sentence").length`);
    c.text = await js(win, `[...document.querySelectorAll(".readr-sentence")].slice(0, 3).map((s) => s.textContent)`);
    c.panelLanguage = await js(win, `document.querySelector("[data-radio-language]")?.value ?? null`);
    if (target) {
      // A subtitle that is a final sentence, with its translation drawn under it.
      const start = Date.now();
      while (Date.now() - start < 150000) {
        const s = await subtitle();
        if (s && s.final && s.translation && s.translation !== "…") {
          c.subtitle = s;
          break;
        }
        if (s && !s.final && !c.previewSubtitle) c.previewSubtitle = s;
        await sleep(250);
      }
      c.subtitleWithTranslation = Boolean(c.subtitle);
    } else {
      await waitFor(win, `document.querySelector("[data-tv-subtitle-original]")`, "subtitle", 60000).catch((e) => (c.subtitleError = e.message));
      c.subtitle = await subtitle();
    }
    c.stageHasVideo = await js(win, `Boolean(document.querySelector("[data-tv-stage] video"))`);
    if (c.sideBySide && target) {
      // With a target language, the current teleprompter line has its key and its translation.
      const translatedLine = `[...document.querySelectorAll("[data-prompt-line=current]")].some((l) => /^\\d+:\\d+$/.test(l.querySelector("[data-sentence-key]")?.dataset.sentenceKey ?? "") && (l.querySelector("[data-prompt-translation]")?.textContent ?? "").replace("…", "").trim().length > 0)`;
      c.teleprompterTranslated = await waitFor(win, translatedLine, `${name} teleprompter translation`, 60000).catch(() => false);
    }
    if (c.sideBySide) c.teleprompter = await js(win, `[...document.querySelectorAll("[data-prompt-line]")].map((l) => ({ role: l.dataset.promptLine, text: l.querySelector("[data-sentence-key]").textContent, key: l.querySelector("[data-sentence-key]").dataset.sentenceKey, translation: l.querySelector("[data-prompt-translation]")?.textContent ?? null }))`);
    c.barTitle = await js(win, `document.querySelector("[data-radio-title]")?.textContent ?? null`);
    if (shotName) await safeShot(win, shotName);
    return c;
  };

  if (only.includes("france24")) {
    await setLang("fr");
    await watch("France 24", "fr", "france24", { shotName: "tv-1-france24", target: process.env.READR_TV_TARGET ?? "en" });
    // Subtitles toggle off and on.
    await js(win, `document.querySelector("[data-tv-subtitles]").click()`);
    await sleep(300);
    r.france24.subtitlesHidden = await js(win, `!document.querySelector("[data-tv-subtitles-box]")`);
    await js(win, `document.querySelector("[data-tv-subtitles]").click()`);
    r.france24.audioOnlyVariant = await js(win, `window.readr.tvAudioOnly(${JSON.stringify("https://live.france24.com/hls/live/2037179/F24_FR_HI_HLS/master_5000.m3u8")})`);
  }

  if (only.includes("asharq")) {
    await setLang("ar");
    const c = await watch("Asharq News", "ar", "asharq", { shotName: "tv-2-asharq", target: "en" });
    if (only.includes("hide")) {
      // Minimising the window plays the audio-only variant; captions carry on; restoring it brings the picture back.
      const before = c.sentences;
      c.audioOnlyVariant = await js(win, `window.readr.tvAudioOnly("https://live-news.asharq.com/asharq.m3u8")`).catch((e) => String(e));
      await js(win, `window.__visible = []; window.readr.onWindowVisible((v) => window.__visible.push(v)); 0`);
      win.minimize();
      await waitFor(win, `[...document.querySelectorAll("video")].some((v) => v.hasAttribute("data-audio-only") && !v.paused && v.currentTime > 1)`, "audio only", 30000).catch((e) => (c.hideError = e.message));
      c.hidden = await videos();
      c.visibilityEvents = await js(win, `window.__visible`);
      await sleep(45000);
      c.sentencesWhileHidden = (await js(win, `document.querySelectorAll(".readr-sentence").length`)) - before;
      c.stillPlayingHidden = await js(win, `[...document.querySelectorAll("video")].some((v) => !v.paused)`);
      win.restore();
      win.setOpacity(0);
      await waitFor(win, playingVideo + ` && ![...document.querySelectorAll("video")].some((v) => v.hasAttribute("data-audio-only"))`, "picture back", 30000).catch((e) => (c.showError = e.message));
      c.shown = await videos();
      await safeShot(win, "tv-3-asharq-after-hide");
    }
  }

  if (only.includes("radio")) {
    // Starting radio stops TV.
    const x = (r.radioStopsTv = {});
    x.before = await videos();
    await js(win, `[...document.querySelectorAll("[data-group=live] button")].find((b) => b.textContent.includes("مونت")).click()`);
    await waitFor(win, `document.querySelector("[data-radio-bar] [data-radio-status]")?.textContent.startsWith("●")`, "radio playing", 60000).catch((e) => (x.playError = e.message));
    await sleep(2000);
    x.videos = await videos();
    x.audios = await js(win, `[...document.querySelectorAll("audio")].map((a) => ({ src: a.getAttribute("src"), paused: a.paused }))`);
    x.ok = x.videos.length === 0 && x.audios.filter((a) => !a.paused).length === 1;
    await js(win, `document.querySelector("[data-radio-stop]").click()`);
    await js(win, `window.readr.liveStop()`);
  }

  // Each built-in plays with captions (READR_ONLY=channels).
  if (only.includes("channels")) {
    const list = (process.env.READR_TV_CHANNELS ?? "fr:Euronews,ar:Al Jazeera,ar:Al Arabiya,ar:Sky News Arabia,ar:France 24 Arabic").split(",");
    r.channels = {};
    for (const entry of list) {
      const [lang, name] = entry.split(":");
      await setLang(lang);
      const c = await watch(name, lang, `ch-${name}`, { shotName: `tv-ch-${name.replace(/\s+/g, "-")}` });
      r.channels[name] = { playing: !c.playError, video: c.video, sentences: c.sentences, text: c.text, subtitle: c.subtitle, error: c.playError ?? c.transcriptError ?? null };
      delete r[`ch-${name}`];
      await js(win, `document.querySelector("[data-radio-stop]")?.click()`);
      await js(win, `window.readr.liveStop()`);
      await sleep(1000);
    }
  }

  if (only.includes("finder")) {
    await setLang("fr");
    const f = (r.finder = {});
    await js(win, `document.querySelector("[data-group=tv] [data-find-channels]").click()`);
    await waitFor(win, `document.querySelectorAll("[data-tv-finder] [data-channel]").length > 0 || document.querySelector("[data-tv-finder-error]")`, "channel list", 180000).catch((e) => (f.error = e.message));
    f.error ??= await js(win, `document.querySelector("[data-tv-finder-error]")?.textContent ?? null`);
    f.language = await js(win, `document.querySelector("[data-tv-finder-language]")?.value`);
    f.first = await js(win, `[...document.querySelectorAll("[data-tv-finder] [data-channel]")].slice(0, 8).map((d) => d.innerText.replace(/\\s+/g, " ").slice(0, 120))`);
    f.count = await js(win, `document.querySelectorAll("[data-tv-finder] [data-channel]").length`);
    f.cached = fs.existsSync(path.join(app.getPath("userData"), "library", "tv-index.json"));
    await safeShot(win, "tv-4-find-channels");
  }
}

// ------------------------------------------------------------------------------------------------ checks

const only = (fallback) => (process.env.READR_ONLY ?? fallback).split(",");
const noError = (...errors) => errors.every((e) => e === undefined);
const transcribed = (x) => x?.sentences >= 2 && noError(x.playError, x.transcriptError);

/** What each run must have shown, from what it found. Every value must be exactly true. */
const CHECKS = {
  radio: (d) => ({
    liveGroup: d.liveGroup === true,
    liveListed: d.liveListed === true,
    radioClicked: d.radioClicked === true,
    radioPlays: noError(d.radioError),
    radioTranscript: d.radioSentences >= 2 && noError(d.radioTranscriptError),
  }),
  clips: (d) => ({ stationClicked: d.clips?.stationClicked === true, clipSaved: d.clips?.ok === true }),
  stations: (d) => {
    const which = process.env.READR_ONLY;
    if (which === "switch") return { onlyTheSecondPlays: d.switch?.ok === true };
    if (which === "ffmpeg") return { transcript: transcribed(d.ffmpeg), pauseStopsFinals: d.ffmpeg?.pauseStopsFinals === true, refusesUnknownAddress: typeof d.ffmpeg?.refused === "string" };
    return Object.fromEntries(STATIONS.filter((st) => !which || which.split(",").includes(st.key)).map((st) => {
      const r = d[st.key];
      return [st.key, { transcript: transcribed(r), ...(st.lang === "ar" ? { translationInPage: r?.translationInPage === true } : {}) }];
    }));
  },
  languages: (d) => {
    const out = {};
    for (const [code, key] of [["fr", "french"], ["ar", "arabic"]]) {
      if (!only("fr,ar").includes(code)) continue;
      const r = d[key];
      out[key] = {
        transcript: transcribed(r),
        translated: Object.keys(r?.byTarget ?? {}).length > 0 && Object.values(r.byTarget).every((t) => noError(t.error, t.translationError)),
        ...(code === "ar" ? { rightToLeft: r?.dir === "rtl", lookupNotEmpty: r?.lookup?.nonEmpty === true } : {}),
      };
    }
    return out;
  },
  player: (d) => {
    const p = d.player ?? {};
    return {
      noBarAtStart: p.noBarAtStart === true,
      transcript: noError(p.playError, p.transcriptError),
      stationPanel: Boolean(p.panel) && p.asideHasArticleFields === false,
      preview: p.french?.found === true,
      liveFooterGone: p.liveFooterGone === true,
      barPartialHiddenOnTranscript: p.barPartialHiddenOnTranscript === true,
      articleOpens: noError(p.articleError),
      barOnArticle: p.barOnArticle === true,
      openTranscriptButton: p.openTranscriptButton === true,
      keepsPlayingWhileReading: p.audioWhileArticle?.stillPlaying === true && p.audioWhileArticle.sameSource === true,
      transcriptGrew: p.transcriptGrew === true,
      openTranscriptHiddenOnTranscript: p.openTranscriptHiddenOnTranscript === true,
      unlimitedSaved: p.savedWindow === 0,
      pausedFromBar: p.pausedFromBar === true,
      playedFromBar: p.playedFromBar === true,
      stopped: p.stopped === true,
      arabicPreview: noError(p.arPlayError) && p.arabic?.found === true,
    };
  },
  floating: (d) => {
    const f = d.floating ?? {};
    return {
      plays: noError(f.playError, f.transcriptError),
      popoutButton: f.popoutButton === true,
      opened: f.opened === true,
      sentences: noError(f.sentencesError),
      translationLine: Boolean(f.translationLine) && noError(f.translationError),
      noHoverTip: f.noHoverTip === true,
      mainMinimized: f.mainMinimized === true,
      transcriptAdvancedWhileMinimised: f.transcriptAdvancedWhileMinimised === true,
      audioWhileMinimised: f.audioWhileMinimised?.stillPlaying === true,
      mainWindowStillInvisible: f.mainWindowStillInvisible === true,
      wordTip: Boolean(f.tip?.word && f.tip.gloss && f.tip.save && f.tip.more) && noError(f.tipError, f.glossError),
      vocabAdded: f.vocabAdded === true,
      translationToggles: f.modeAfterToggle === "original" && f.translationHiddenInFloating === true && f.modeRestored === f.modeBefore,
      pausedFromFloating: f.pausedFromFloating === true,
      playedFromFloating: f.playedFromFloating === true,
      moreOpensDialogInMain: f.moreOpensDialogInMain === true,
      closed: f.closed === true,
      barAfterClose: f.barAfterClose === true,
      audioAfterClose: f.audioAfterClose === true,
      boundsSaved: f.boundsSaved === true,
      reopened: f.reopened === true,
      closedWhenRadioStopped: f.closedWhenRadioStopped === true,
    };
  },
  nowplaying: (d) => {
    const n = d.nowPlaying ?? {};
    return {
      plays: noError(n.playError),
      articleOpens: noError(n.articleError),
      reads: noError(n.readError),
      radioPausedByReading: n.radioPausedByReading === true,
      floatingShowsArticle: Boolean(n.floatingTitle) && noError(n.floatingError, n.nextError),
      readingEndsWhenRadioResumes: noError(n.readerStillThere),
      floatingFollowsRadio: noError(n.floatingRadioError) && Boolean(n.floatingTitleAfter?.includes("franceinfo")),
      radioPlaying: n.radioPlaying === true,
      closed: n.closed === true,
    };
  },
  tv: (d) => {
    const t = d.tv ?? {};
    const runs = only("france24,asharq,hide,radio,finder");
    const channel = (c, { translated }) => ({
      clicked: c?.clicked === true,
      transcript: transcribed(c),
      pictureInStage: c?.stageHasVideo === true,
      ...(translated ? { subtitleTranslated: c?.subtitleWithTranslation === true } : { subtitle: noError(c?.subtitleError) }),
      ...(c?.sideBySide && translated ? { teleprompterTranslated: c.teleprompterTranslated === true } : {}),
    });
    const out = { groupsInOrder: t.groupsInOrder === true };
    if (runs.includes("france24")) out.france24 = { ...channel(t.france24, { translated: true }), subtitlesHide: t.france24?.subtitlesHidden === true };
    if (runs.includes("asharq")) {
      const c = t.asharq;
      out.asharq = channel(c, { translated: true });
      if (runs.includes("hide")) Object.assign(out.asharq, { audioOnlyWhileHidden: noError(c?.hideError) && c?.stillPlayingHidden === true, captionsWhileHidden: c?.sentencesWhileHidden > 0, pictureBack: noError(c?.showError) });
    }
    if (runs.includes("radio")) out.radioStopsTv = t.radioStopsTv?.ok === true && noError(t.radioStopsTv.playError);
    if (runs.includes("channels")) out.channels = Object.fromEntries(Object.entries(t.channels ?? {}).map(([name, c]) => [name, c.playing === true && c.sentences >= 2]));
    if (runs.includes("finder")) out.finder = t.finder?.count > 0 && !t.finder.error;
    return out;
  },
};

run()
  .then(() => true, (e) => ((details.error = e.message), false))
  .then((completed) => {
    console.log("LIVE_DETAILS " + JSON.stringify(details));
    finish(app, "LIVE_RESULTS", { completed, ...(CHECKS[process.env.READR_CHECK] ?? CHECKS.radio)(details) });
  });
