// End-to-end check of the review screen: three new cards are reviewed with Space then 3, which logs
// three reviews and leaves nothing due; then a radio card with a clip and an Arabic card are shown
// front and back for screenshots. Runs hidden, against its own temporary userData.
//
//   npm run build && npx electron tests/e2e/review-harness.js [outDir]

const { app, BrowserWindow } = require("electron");
const { DatabaseSync } = require("node:sqlite");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sleep, js, waitFor, screenshots, finish, chooseLang } = require("./fixtures");

const last = process.argv[process.argv.length - 1];
const outDir = path.resolve(last.endsWith(".js") ? fs.mkdtempSync(path.join(os.tmpdir(), "readr-review-shots-")) : last);
fs.mkdirSync(outDir, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-review-"));
app.setPath("userData", userData);

process.env.READR_NO_SIDECAR = "1";
process.env.READR_HIDDEN = "1";
process.env.READR_SIDECAR_PORT = "18785"; // nothing listens: never a running Readr's real servers
process.env.READR_TTS_PORT = "18786";
process.env.READR_RADIO_BROWSER = "http://127.0.0.1:9";
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
app.dock?.hide();

const results = {};
const shot = screenshots(outDir);
const key = (win, k) => js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true }))`);
const currentCard = (win) => js(win, `document.querySelector("[data-review-card]")?.dataset.reviewCard ?? null`);
const db = () => new DatabaseSync(path.join(userData, "readr.db"));

/** One second of a soft tone as Ogg Opus, like a live sentence's clip; null without ffmpeg. */
function oggClip() {
  try {
    return execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=1", "-af", "volume=0.2", "-c:a", "libopus", "-f", "ogg", "-"], { maxBuffer: 1 << 20 });
  } catch {
    return null;
  }
}

/** Two minutes of a low tone as MP3: a stand-in radio stream. Null without ffmpeg. */
function radioStream() {
  try {
    return execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=110:duration=120", "-af", "volume=0.05", "-c:a", "libmp3lame", "-b:a", "32k", "-f", "mp3", "-"], { maxBuffer: 8 << 20 });
  } catch {
    return null;
  }
}

/** Serves `body` as audio on a free local port (never Readr's own 8765–8767). */
function serveAudio(body) {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.setHeader("content-type", "audio/mpeg");
      res.end(body);
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

/** A stand-in Magpie on the harness's voice port: records what it is asked to say (and in which language)
 * and answers with a short silence. */
const said = [];
function fakeMagpie() {
  const n = 22050 * 0.4;
  const wav = Buffer.alloc(44 + n * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(22050, 24); wav.writeUInt32LE(44100, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(n * 2, 40);
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        if (req.url === "/speak") {
          const { text, lang } = JSON.parse(body);
          said.push({ text, lang });
          res.setHeader("content-type", "audio/wav");
          return res.end(wav);
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true, ready: true, voices: ["Aria"], message: "Ready" }));
      });
    });
    server.listen(Number(process.env.READR_TTS_PORT), "127.0.0.1", () => resolve(server));
  });
}

const frCard = (form, translation, sentence, span) => ({
  lang: "fr", form, translation, definition: null,
  example: { sentence, sentenceTranslation: null, sourceKind: "article", sourceId: null, sourceTitle: "Les archives oubliées", sourceUrl: "https://www.lemonde.fr/culture/article/archives.html", span },
});

async function openReview(win) {
  await js(win, `document.querySelector("[data-nav=home]").click()`);
  await sleep(200);
  await js(win, `document.querySelector("[data-nav=review]").click()`);
  await waitFor(win, `document.querySelector("[data-review-card], [data-review-empty]")`, "review screen");
}

async function run() {
  await fakeMagpie();
  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
  await js(win, `localStorage.setItem("readr.settings.v1", JSON.stringify({ currentLang: "fr" }))`);
  win.webContents.reload();
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  await waitFor(win, `document.querySelector("[data-nav=review]")`, "sidebar");
  await js(win, `window.readr.libraryState("fr")`);

  // 1. Three new cards: the sidebar says 3, and Space then 3, three times, reviews them all.
  for (const c of [
    frCard("archive", "archive, record", "Les archives sont ouvertes au public.", [4, 12]),
    frCard("mettre en cause", "to call into question", "Le ministre a été mis en cause hier.", [18, 30]),
    frCard("historien", "historian", "Les historiens ont longtemps ignoré ces journaux.", [4, 14]),
  ]) await js(win, `window.readr.cardsAdd(${JSON.stringify(c)})`);
  await waitFor(win, `document.querySelector("[data-nav=review] [data-badge='3']")`, "Review badge of 3");
  results.badgeThree = true;
  await openReview(win);
  results.frontShot = await shot(win, "review-front");
  results.frontHasPhrase = await js(win, `document.querySelector("[data-review-phrase]")?.textContent === "archives" && document.querySelector("[data-review-form]").textContent === "archive"`);
  // The card says itself as it arrives: the word, then the sentence, in French, by Magpie.
  for (let t = 0; t < 50 && said.length < 2; t++) await sleep(100);
  results.cardSaysItself = JSON.stringify(said.slice(0, 2)) === JSON.stringify([{ text: "archive", lang: "fr" }, { text: "Les archives sont ouvertes au public.", lang: "fr" }]);
  if (!results.cardSaysItself) console.log("said: " + JSON.stringify(said));
  await waitFor(win, `!document.querySelector("[data-review-card] [data-playing]")`, "card finished saying itself", 5000);
  // Each part has its own button; R says the whole card again, the word first.
  await js(win, `document.querySelector("[data-review-play]").click()`);
  await waitFor(win, `document.querySelector("[data-review-play][data-playing]")`, "sentence button plays", 3000);
  results.sentenceButton = !(await js(win, `document.querySelector("[data-review-say-word][data-playing]")`));
  await js(win, `document.querySelector("[data-review-say-word]").click()`);
  await waitFor(win, `document.querySelector("[data-review-say-word][data-playing]")`, "word button plays", 3000);
  results.wordButtonReplaces = !(await js(win, `document.querySelector("[data-review-play][data-playing]")`));
  await waitFor(win, `!document.querySelector("[data-review-card] [data-playing]")`, "word said", 5000);
  await key(win, "r");
  await waitFor(win, `document.querySelector("[data-review-say-word][data-playing]")`, "R says the word", 3000);
  await waitFor(win, `document.querySelector("[data-review-play][data-playing]")`, "then the sentence", 3000);
  results.replayKeySaysBoth = true;

  // Keys typed into a field are not the review's.
  results.inputKeysIgnored = await js(win, `(() => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    const revealed = document.querySelector("[data-revealed]") !== null;
    input.remove();
    return !revealed;
  })()`);
  results.rateBeforeRevealIgnored = await (async () => {
    const before = await currentCard(win);
    await key(win, "3");
    await sleep(300);
    return (await currentCard(win)) === before && !(await js(win, `document.querySelector("[data-revealed]")`));
  })();

  for (let i = 0; i < 3; i++) {
    const before = await currentCard(win);
    await key(win, " ");
    await waitFor(win, `document.querySelector("[data-revealed]") && [...document.querySelectorAll("[data-interval]")].every((e) => e.textContent.trim())`, `card ${i + 1} revealed with intervals`);
    if (i === 0) {
      results.plainBackShot = await shot(win, "review-back-plain");
      // Each button: its name, when the card would come back ("1 minute", "3 days": fuzzed, so not exact) and its key.
      const labels = await js(win, `[...document.querySelectorAll("[data-rate]")].map((b) => b.innerText.replace(/\\n+/g, " "))`);
      results.intervals = labels.length === 4 && ["Again", "Hard", "Good", "Easy"].every((name, k) => new RegExp(`^${name} \\d[\\d.]* (minute|hour|day|month|year)s? ${k + 1}$`).test(labels[k]));
      if (!results.intervals) console.log("intervals: " + JSON.stringify(labels));
    }
    if (i === 1) {
      // A fast double press: both keys land before the screen redraws. Only one review may be logged.
      await js(win, `["3", "3"].forEach((k) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })))`);
    } else await key(win, "3");
    await waitFor(win, `(document.querySelector("[data-review-card]")?.dataset.reviewCard ?? null) !== ${JSON.stringify(before)}`, `card ${i + 1} rated`);
    if (i === 1) {
      await sleep(400);
      const d = db();
      results.doublePressOneReview = d.prepare("select count(*) as n from reviews where card_id = ?").get(before).n === 1;
      d.close();
    }
  }
  await waitFor(win, `document.querySelector("[data-review-empty]")`, "empty state");
  const d = db();
  results.threeReviews = d.prepare("select count(*) as n from reviews").get().n === 3 && d.prepare("select count(*) as n from reviews where rating = 3").get().n === 3;
  results.threeReviewActivities = d.prepare("select count(*) as n from activity where kind = 'review'").get().n === 3;
  d.close();
  const counts = await js(win, `window.readr.cardsCounts("fr", 20)`);
  results.dueCountZero = counts.due + counts.new === 0;
  await waitFor(win, `!document.querySelector("[data-nav=review] [data-badge]")`, "badge cleared");
  results.badgeCleared = true;
  results.emptyCopy = await js(win, `document.querySelector("[data-review-empty]").innerText.includes("Nothing due. New cards come in at 4 AM.")`);
  await waitFor(win, `document.querySelector("[data-review-today]")?.innerText === "Today: 3 reviews · 0 min listening"`, "today footer");
  results.footer = true;
  results.emptyShot = await shot(win, "review-empty");

  // 2. A card from the radio with its clip: it plays on arrival; the back names the station.
  const clip = oggClip();
  {
    const w = db();
    const session = crypto.randomUUID();
    const sentence = crypto.randomUUID();
    const at = Date.now() - 3 * 60 * 60 * 1000;
    w.prepare("insert into live_sessions (id, kind, station_id, station_name, lang, started_at, ended_at) values (?, 'radio', 'fc', 'France Culture', 'fr', ?, ?)").run(session, at, at + 600000);
    w.prepare("insert into live_sentences (id, session_id, t, text, translation) values (?, ?, 12, ?, null)").run(sentence, session, "Le gouvernement envisage de reporter la réforme des retraites.");
    w.close();
    await js(win, `window.readr.cardsAdd(${JSON.stringify({
      lang: "fr", form: "reporter", translation: "to postpone", definition: "remettre à plus tard",
      example: { sentence: "Le gouvernement envisage de reporter la réforme des retraites.", sentenceTranslation: "The government is considering postponing the pension reform.", sourceKind: "radio", sourceId: "fc", sourceTitle: "France Culture", sourceUrl: "http://127.0.0.1:9/franceculture.mp3", span: [28, 36], liveSentenceId: sentence, at },
    })})`);
    if (clip) {
      const u = db();
      u.prepare("update card_examples set clip = ? where live_sentence_id = ?").run(clip, sentence);
      u.close();
    }
  }
  // The radio is playing when the clip card appears: the clip pauses it, and it stays paused.
  const stream = clip && radioStream();
  const radioPlaying = `[...document.querySelectorAll("audio")].some((a) => !a.paused)`;
  if (stream) {
    const server = await serveAudio(stream);
    const url = `http://127.0.0.1:${server.address().port}/stream.mp3`;
    await js(win, `window.readr.saveStation(${JSON.stringify({ id: "check-tone", name: "Tone FM", url, homepage: "", favicon: "", country: "", countrycode: "", tags: [], bitrate: 32, hls: false, languages: ["fr"], codec: "MP3" })}, "fr")`);
    // Opened the way a pasted address is.
    await js(win, `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Add article").click()`);
    await sleep(300);
    await js(win, `(() => { const i = document.querySelector("input[placeholder^='Paste']"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ${JSON.stringify(url)}); i.dispatchEvent(new Event("input", { bubbles: true })); i.form.requestSubmit(); })()`);
    await waitFor(win, radioPlaying, "radio playing", 15000);
    results.radioWasPlaying = true;
  }
  await openReview(win);
  await waitFor(win, `document.querySelector("[data-review-form]")?.textContent === "reporter"`, "radio card");
  if (stream) {
    await waitFor(win, `document.querySelector("[data-review-play][data-playing]")`, "clip autoplays over the radio", 5000);
    await sleep(500);
    results.clipPausedRadio = !(await js(win, radioPlaying));
  }
  if (clip) {
    await waitFor(win, `document.querySelector("[data-review-play]")`, "play button");
    await waitFor(win, `document.querySelector("[data-review-play][data-playing]")`, "clip autoplays", 5000);
    results.clipAutoplays = true;
  }
  results.radioWordSaid = said.some((x) => x.text === "reporter") && !said.some((x) => x.text.startsWith("Le gouvernement")); // the sentence is its clip
  results.radioFrontShot = await shot(win, "review-front-clip");
  await key(win, " ");
  await waitFor(win, `document.querySelector("[data-review-source]") && [...document.querySelectorAll("[data-interval]")].every((e) => e.textContent.trim())`, "radio card back");
  await sleep(1300); // the clip has finished
  results.radioBackShot = await shot(win, "review-back-clip");
  if (stream) results.radioStaysPaused = !(await js(win, radioPlaying)); // nothing resumes by itself
  // The station's name is isolated content inside the English line, so an Arabic one never mirrors it.
  results.radioSource = await js(win, `/^\\u2068France Culture\\u2069 · \\d\\d:\\d\\d$/.test(document.querySelector("[data-review-source]").innerText.trim())`);
  results.backShowsAll = await js(win, `(() => { const b = document.querySelector("[data-review-back]").innerText; return b.includes("to postpone") && b.includes("remettre à plus tard") && b.includes("The government is considering postponing the pension reform."); })()`);
  await key(win, "3");
  await waitFor(win, `document.querySelector("[data-review-empty]")`, "radio card done");

  // 3. An Arabic card reads right to left.
  await js(win, `window.readr.cardsAdd(${JSON.stringify({
    lang: "ar", form: "وزير", translation: "minister", definition: null,
    example: { sentence: "قال الوزير إن الحكومة ستعمل على خفض الأسعار.", sentenceTranslation: "The minister said the government would work to lower prices.", sourceKind: "article", sourceId: null, sourceTitle: "الشرق الأوسط", sourceUrl: "https://aawsat.com/node/123", span: [4, 10] },
  })})`);
  await chooseLang(win, "ar");
  await waitFor(win, `document.querySelector("[data-review-form]")?.textContent === "وزير" && document.querySelector("[data-review-phrase]")`, "Arabic card with its example");
  const arabicSaid = () => said.some((x) => x.lang === "ar" && x.text === "وزير") && said.some((x) => x.lang === "ar" && x.text.startsWith("قال الوزير"));
  for (let t = 0; t < 50 && !arabicSaid(); t++) await sleep(100);
  results.arabicSaid = arabicSaid();
  results.arabicRtl = await js(win, `document.querySelector("[data-review-form]").dir === "rtl" && document.querySelector("[data-review-sentence]").dir === "rtl" && document.querySelector("[data-review-phrase]").textContent === "الوزير"`);
  // The sentence runs right to left; its row (sentence, then the play button) keeps the chrome's order.
  results.arabicRowNotMirrored = await js(win, `getComputedStyle(document.querySelector("[data-review-sentence]").parentElement).flexDirection === "row" && getComputedStyle(document.querySelector("[data-review-sentence]")).direction === "rtl"`);
  results.arabicFrontShot = await shot(win, "review-arabic-front");
  await key(win, " ");
  await waitFor(win, `document.querySelector("[data-review-back]") && [...document.querySelectorAll("[data-interval]")].every((e) => e.textContent.trim())`, "Arabic back");
  results.arabicBackShot = await shot(win, "review-arabic-back");
}

run()
  .then(() => {
    finish(app, "E2E_REVIEW_RESULTS", results);
  })
  .catch((err) => {
    console.log("E2E_REVIEW_FAILED " + err.message + " " + JSON.stringify(results));
    app.exit(1);
  });
