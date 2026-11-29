// End-to-end check of the cards list, the Earlier list of past radio transcripts and the Anki export.
// French and Arabic cards (one from the radio, with its clip) and a station's past sessions are
// seeded; the list is searched, a card is edited, suspended and deleted; the cards are exported (the
// folder picker answers with a temporary folder); a radio example opens its past transcript at its
// sentence, where a word is added as a card without audio; the review screen opens the same
// transcript. Runs hidden, against its own temporary userData.
//
//   npm run build && npx electron tests/e2e/cards-harness.js [outDir]

const { app, BrowserWindow, dialog } = require("electron");
const { DatabaseSync } = require("node:sqlite");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sleep, js, waitFor, screenshots, finish, chooseLang } = require("./fixtures");

const last = process.argv[process.argv.length - 1];
const outDir = path.resolve(last.endsWith(".js") ? fs.mkdtempSync(path.join(os.tmpdir(), "readr-cards-shots-")) : last);
fs.mkdirSync(outDir, { recursive: true });
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-cards-"));
app.setPath("userData", userData);
const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-anki-"));

process.env.READR_NO_SIDECAR = "1";
process.env.READR_HIDDEN = "1";
process.env.READR_SIDECAR_PORT = "18787"; // nothing listens: never a running Readr's real servers
process.env.READR_TTS_PORT = "18788";
process.env.READR_RADIO_BROWSER = "http://127.0.0.1:9";
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
app.dock?.hide();

// The export's folder picker is a native dialog: it answers with the temporary folder.
let pickerAsked = 0;
dialog.showOpenDialog = async () => {
  pickerAsked++;
  return { canceled: false, filePaths: [exportDir] };
};

const results = {};
const shot = screenshots(outDir);
const db = () => new DatabaseSync(path.join(userData, "readr.db"));
const click = (win, selector) => js(win, `document.querySelector(${JSON.stringify(selector)}).click()`);
const row = (form) => `[...document.querySelectorAll("[data-card]")].find((r) => r.querySelector("[data-card-form]").textContent === ${JSON.stringify(form)})`;

/** Six seconds of a soft tone as Ogg Opus, like a live sentence's clip (long enough to stop it mid-play); null without ffmpeg. */
function oggClip() {
  try {
    return execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=6", "-af", "volume=0.2", "-c:a", "libopus", "-f", "ogg", "-"], { maxBuffer: 1 << 20 });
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

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** A past session of a station with its sentences (seconds from the stream's start); returns the sentence ids. */
function seedSession(w, { station, name, lang, startedAt, minutes, sentences }) {
  const id = crypto.randomUUID();
  w.prepare("insert into live_sessions (id, kind, station_id, station_name, lang, started_at, ended_at) values (?, 'radio', ?, ?, ?, ?, ?)").run(id, station, name, lang, startedAt, startedAt + minutes * 60_000);
  const ids = sentences.map(([t, text]) => {
    const sid = crypto.randomUUID();
    w.prepare("insert into live_sentences (id, session_id, t, text, translation) values (?, ?, ?, ?, null)").run(sid, id, t, text);
    return sid;
  });
  return { id, ids };
}

const article = (lang, form, translation, sentence, span, sourceTitle, sourceUrl, sentenceTranslation = null) => ({
  lang, form, translation, definition: null,
  example: { sentence, sentenceTranslation, sourceKind: "article", sourceId: null, sourceTitle, sourceUrl, span },
});

async function run() {
  require("../../dist-electron/electron/main.js");
  await app.whenReady();
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(100);
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.setSize(1280, 820);
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once("did-finish-load", r) : r()));
  await js(win, `localStorage.setItem("readr.settings.v1", JSON.stringify({ currentLang: "fr" }))`);
  win.webContents.reload();
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  await waitFor(win, `document.querySelector("[data-nav=cards]")`, "sidebar");
  await js(win, `window.readr.libraryState("fr")`);

  // ---------------------------------------------------------------- seed
  const now = Date.now();
  const clip = oggClip();
  const frSentence = "Le gouvernement envisage de reporter la réforme des retraites.";
  const arSentence = "قال المتحدث إن المفاوضات ستستأنف الأسبوع المقبل.";
  let frHeard, arHeard, frOther;
  {
    const w = db();
    frHeard = seedSession(w, {
      station: "check-fc", name: "France Culture", lang: "fr", startedAt: now - 3 * HOUR, minutes: 42,
      sentences: [[2, "Bonjour à tous, il est huit heures."], [5.5, "Voici les titres de l'actualité."], [21, frSentence], [26, "Les syndicats appellent à la grève jeudi."], [44, "La météo maintenant, avec du soleil sur tout le pays."]],
    });
    frOther = seedSession(w, { station: "check-fc", name: "France Culture", lang: "fr", startedAt: now - 1 * HOUR, minutes: 25, sentences: [[3, "Un débat sur l'école."]] });
    seedSession(w, { station: "check-fc", name: "France Culture", lang: "fr", startedAt: now - DAY - 2 * HOUR, minutes: 61, sentences: [[4, "Le journal de la nuit."]] });
    seedSession(w, { station: "check-fc", name: "France Culture", lang: "fr", startedAt: now - 4 * DAY, minutes: 18, sentences: [[1, "Une émission plus ancienne."]] });
    arHeard = seedSession(w, {
      station: "check-mcd", name: "مونت كارلو الدولية", lang: "ar", startedAt: now - 2 * HOUR, minutes: 35,
      sentences: [[3, "مساء الخير، هذه نشرة الأخبار."], [9, arSentence], [15, "وفي الرياضة، فاز المنتخب الوطني."]],
    });
    seedSession(w, { station: "check-mcd", name: "مونت كارلو الدولية", lang: "ar", startedAt: now - DAY - 5 * HOUR, minutes: 50, sentences: [[2, "نشرة المساء."]] });
    w.close();
  }
  const lemonde = "https://www.lemonde.fr/culture/article/archives.html";
  for (const c of [
    article("fr", "archive", "archive, record", "Les archives sont ouvertes au public.", [4, 12], "Les archives oubliées", lemonde, "The archives are open to the public."),
    article("fr", "chat", "cat", "Le chat dort sur le canapé.", [3, 7], "Les archives oubliées", lemonde),
    article("fr", "chat", "cat", "Un chat noir traverse la rue.", [3, 7], "Rue des Martyrs", "https://www.liberation.fr/x.html"),
    article("fr", "mettre en cause", "to call into question", "Le ministre a été mis en cause hier.", [18, 30], "Les archives oubliées", lemonde),
    article("fr", "historien", "historian", "Les historiens ont longtemps ignoré ces journaux.", [4, 14], "Les archives oubliées", lemonde),
    article("ar", "وزير", "minister", "قال الوزير إن الحكومة ستعمل على خفض الأسعار.", [4, 10], "الشرق الأوسط", "https://aawsat.com/node/123", "The minister said the government would work to lower prices."),
  ]) await js(win, `window.readr.cardsAdd(${JSON.stringify(c)})`);
  const heardCard = (lang, form, translation, sentence, span, liveSentenceId, station, name, sentenceTranslation) => ({
    lang, form, translation, definition: null,
    example: { sentence, sentenceTranslation, sourceKind: "radio", sourceId: station, sourceTitle: name, sourceUrl: null, span, liveSentenceId, at: now - 3 * HOUR + 21_000 },
  });
  await js(win, `window.readr.cardsAdd(${JSON.stringify(heardCard("fr", "reporter", "to postpone", frSentence, [28, 36], frHeard.ids[2], "check-fc", "France Culture", "The government is considering postponing the pension reform."))})`);
  await js(win, `window.readr.cardsAdd(${JSON.stringify(heardCard("ar", "مفاوضات", "negotiations", arSentence, [15, 24], arHeard.ids[1], "check-mcd", "مونت كارلو الدولية", "The spokesman said negotiations would resume next week."))})`);
  if (clip) {
    const u = db();
    u.prepare("update card_examples set clip = ? where live_sentence_id in (?, ?)").run(clip, frHeard.ids[2], arHeard.ids[1]);
    u.close();
  }

  // ---------------------------------------------------------------- the list
  await waitFor(win, `document.querySelector("[data-nav=cards] [data-badge='5']")`, "Cards badge of 5");
  results.sidebarCount = await js(win, `document.querySelector("[data-nav=cards]").innerText.trim().replace(/\\s+/g, " ") === "Cards 5"`);
  await click(win, "[data-nav=cards]");
  await waitFor(win, `document.querySelectorAll("[data-card]").length === 5`, "five cards");
  results.listAtoZ = await js(win, `[...document.querySelectorAll("[data-card-form]")].map((e) => e.textContent).join() === "archive,chat,historien,mettre en cause,reporter"`);
  results.totalLine = await js(win, `document.querySelector("[data-cards-total]").textContent.replace(/[\\u2068\\u2069]/g, "") === "5 cards in French"`);
  results.cardsFrShot = await shot(win, "cards-fr");

  // Search by form or translation.
  const search = (q) => js(win, `(() => { const i = document.querySelector("[data-cards-search]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ${JSON.stringify(q)}); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await search("histor");
  await waitFor(win, `document.querySelectorAll("[data-card]").length === 1 && document.querySelector("[data-card-form]").textContent === "historien"`, "search by form");
  await search("postpone");
  await waitFor(win, `document.querySelectorAll("[data-card]").length === 1 && document.querySelector("[data-card-form]").textContent === "reporter"`, "search by translation");
  results.search = true;
  await search("");
  await waitFor(win, `document.querySelectorAll("[data-card]").length === 5`, "search cleared");

  // A card opens in place: its examples, the clip, and where each came from.
  await js(win, `${row("reporter")}.querySelector("[data-card-toggle]").click()`);
  await waitFor(win, `${row("reporter")}.querySelector("[data-card-example]")`, "reporter's example");
  results.radioExample = await js(win, `(() => { const r = ${row("reporter")}; return r.querySelector("mark").textContent === "reporter" && r.innerText.includes("The government is considering postponing the pension reform.") && /\\u2068France Culture\\u2069 · \\d\\d:\\d\\d/.test(r.querySelector("[data-card-source]").innerText); })()`);
  if (clip) {
    await js(win, `${row("reporter")}.querySelector("[data-card-play]").click()`);
    await waitFor(win, `${row("reporter")}.querySelector("[data-card-play][data-playing]")`, "clip playing", 5000);
    results.clipPlays = true;
  }
  await js(win, `${row("chat")}.querySelector("[data-card-toggle]").click()`);
  await waitFor(win, `${row("chat")}.querySelectorAll("[data-card-example]").length === 2`, "chat's two examples");
  results.cardsFrOpenShot = await shot(win, "cards-fr-open");
  // An open card can say its word, and every example can be heard: a read one by Magpie, a heard one by its clip.
  results.sayWordButton = await js(win, `${row("chat")}.querySelector("[data-card-say-word]")?.innerText.trim() === "Say the word"`);
  results.readSentenceButtons = await js(win, `[...${row("chat")}.querySelectorAll("[data-card-example]")].every((e) => e.querySelector("[data-card-play]")?.title === "Read the sentence aloud" || e.querySelector("[data-card-play]")?.title === "Play the clip")`);

  // Edit the translation and definition (saved when the field is left). The hidden window never has
  // focus, so leaving the field is dispatched as the event React listens for.
  const edit = (form, field, value) =>
    js(win, `(() => { const t = ${row(form)}.querySelector("[data-card-field=${field}]"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, ${JSON.stringify(value)}); t.dispatchEvent(new Event("input", { bubbles: true })); t.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); })()`);
  await edit("chat", "translation", "cat, tomcat");
  await edit("chat", "definition", "un petit félin domestique");
  await waitFor(win, `${row("chat")}.querySelector("[data-card-translation]").textContent === "cat, tomcat"`, "edited translation shown");
  {
    const d = db();
    const c = d.prepare("select translation, definition from cards where form = 'chat'").get();
    results.edited = c.translation === "cat, tomcat" && c.definition === "un petit félin domestique";
    d.close();
  }
  // Typing a digit into a field doesn't switch the reading view.
  await js(win, `${row("chat")}.querySelector("[data-card-field=definition]").dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }))`);
  results.digitsStayInField = await js(win, `(JSON.parse(localStorage.getItem("readr.settings.v1")).viewMode ?? "interlinear") !== "bilingual"`);

  // Suspend, then delete after confirming.
  await js(win, `${row("historien")}.querySelector("[data-card-toggle]").click()`);
  await waitFor(win, `${row("historien")}.querySelector("[data-card-suspend]")`, "historien open");
  await js(win, `${row("historien")}.querySelector("[data-card-suspend]").click()`);
  await waitFor(win, `${row("historien")}.querySelector("[data-card-status]").textContent === "Suspended"`, "suspended");
  {
    const d = db();
    results.suspended = d.prepare("select suspended from cards where form = 'historien'").get().suspended === 1;
    d.close();
  }
  await js(win, `${row("mettre en cause")}.querySelector("[data-card-toggle]").click()`);
  await waitFor(win, `${row("mettre en cause")}.querySelector("[data-card-delete]")`, "mettre en cause open");
  await js(win, `${row("mettre en cause")}.querySelector("[data-card-delete]").click()`);
  results.deleteAsks = await js(win, `${row("mettre en cause")}.innerText.includes("Delete this card and its review history?") && document.querySelectorAll("[data-card]").length === 5`);
  await js(win, `${row("mettre en cause")}.querySelector("[data-card-delete-confirm]").click()`);
  await waitFor(win, `document.querySelectorAll("[data-card]").length === 4 && document.querySelector("[data-nav=cards] [data-badge='4']")`, "card deleted");
  {
    const d = db();
    results.deleted = d.prepare("select count(*) as n from cards where form = 'mettre en cause'").get().n === 0;
    d.close();
  }

  // ---------------------------------------------------------------- export
  await click(win, "[data-cards-export]");
  await waitFor(win, `document.querySelector("[data-cards-exported]")`, "export done");
  const exportedText = await js(win, `document.querySelector("[data-cards-exported]").innerText.trim()`);
  results.exportCopy = clip
    ? exportedText === "Exported 4 cards. To include the audio, copy the media folder's files into Anki's media folder."
    : exportedText === "Exported 4 cards.";
  results.exportAskedFolder = pickerAsked === 1;
  {
    const notes = fs.readFileSync(path.join(exportDir, "readr-cards.txt"), "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
    const reporter = notes.find((l) => l.startsWith("<b>reporter</b>"))?.split("\t");
    const d = db();
    const exId = d.prepare("select e.id from card_examples e join cards c on c.id = e.card_id where c.form = 'reporter'").get().id;
    d.close();
    results.exportNotes = notes.length === 4 && reporter?.length === 5 && reporter[3] === "France Culture" && reporter[4] === "readr readr::fr";
    if (clip) {
      results.exportSoundTag = reporter?.[2] === `[sound:readr-${exId}.ogg]`;
      results.exportMedia = fs.readFileSync(path.join(exportDir, "media", `readr-${exId}.ogg`)).equals(clip) && fs.readdirSync(path.join(exportDir, "media")).length === 1;
    }
  }

  // ---------------------------------------------------------------- edits are never lost
  // The hidden window never has focus: entering and leaving a field are dispatched as React listens for them.
  const typeInto = (form, field, value) =>
    js(win, `(() => { const t = ${row(form)}.querySelector("[data-card-field=${field}]"); t.dispatchEvent(new FocusEvent("focusin", { bubbles: true })); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, ${JSON.stringify(value)}); t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const leave = (form, field) => js(win, `${row(form)}.querySelector("[data-card-field=${field}]").dispatchEvent(new FocusEvent("focusout", { bubbles: true }))`);
  const cardRow = (form) => {
    const d = db();
    const c = d.prepare("select translation, definition from cards where form = ?").get(form);
    d.close();
    return c;
  };
  const lent = await js(win, `window.readr.cardsAdd(${JSON.stringify(article("fr", "lent", "", "Le train est lent.", [13, 17], "Les archives oubliées", lemonde))})`);
  await waitFor(win, `${row("lent")}`, "lent listed");
  await js(win, `${row("lent")}.querySelector("[data-card-toggle]").click()`);
  await waitFor(win, `${row("lent")}.querySelector("[data-card-field=translation]")`, "lent open");
  // A translation arriving while the reader types doesn't wipe what they typed.
  await typeInto("lent", "translation", "slow-moving");
  await js(win, `window.readr.cardsFillTranslation(${JSON.stringify(lent.card.id)}, "slow")`);
  await waitFor(win, `${row("lent")}.querySelector("[data-card-translation]").textContent === "slow"`, "the filled translation arrives");
  results.draftKeptWhileTyping = await js(win, `${row("lent")}.querySelector("[data-card-field=translation]").value === "slow-moving"`);
  await leave("lent", "translation");
  await waitFor(win, `${row("lent")}.querySelector("[data-card-translation]").textContent === "slow-moving"`, "the draft saved");
  results.draftSaved = cardRow("lent").translation === "slow-moving";
  // A save that fails puts back what was saved and says so.
  await typeInto("lent", "definition", "x".repeat(2001));
  await leave("lent", "definition");
  await waitFor(win, `${row("lent")}.querySelector("[data-card-field-failed]")`, "the save failed");
  results.saveFailureSaid = await js(win, `(() => { const r = ${row("lent")}; return r.querySelector("[data-card-field-failed]").textContent.trim() === "Couldn't save. Try again." && r.querySelector("[data-card-field=definition]").value === ""; })()`);
  // Closing the card mid-edit still saves.
  await typeInto("lent", "definition", "qui avance doucement");
  await js(win, `${row("lent")}.querySelector("[data-card-toggle]").click()`);
  for (let i = 0; i < 30 && cardRow("lent").definition !== "qui avance doucement"; i++) await sleep(150);
  results.savedOnCollapse = cardRow("lent").definition === "qui avance doucement";
  // A clip stops when its card closes.
  if (clip) {
    await js(win, `${row("reporter")}.querySelector("[data-card-toggle]").click()`);
    await waitFor(win, `${row("reporter")}.querySelector("[data-card-play]")`, "reporter's clip");
    await js(win, `${row("reporter")}.querySelector("[data-card-play]").click()`);
    await waitFor(win, `${row("reporter")}.querySelector("[data-card-play][data-playing]")`, "clip playing", 5000);
    await js(win, `${row("reporter")}.querySelector("[data-card-toggle]").click()`);
    await sleep(200);
    await js(win, `${row("reporter")}.querySelector("[data-card-toggle]").click()`);
    await waitFor(win, `${row("reporter")}.querySelector("[data-card-play]")`, "reporter open again");
    await sleep(400);
    results.clipStopsOnCollapse = await js(win, `!${row("reporter")}.querySelector("[data-card-play][data-playing]")`);
    await js(win, `${row("reporter")}.querySelector("[data-card-toggle]").click()`); // closed again
    await waitFor(win, `!${row("reporter")}.querySelector("[data-card-details]")`, "reporter closed");
  }

  // ---------------------------------------------------------------- past transcript, from the list
  await js(win, `${row("reporter")}.querySelector("[data-card-toggle]").click()`);
  await waitFor(win, `${row("reporter")}.querySelector("[data-card-source]")`, "reporter open again");
  await js(win, `${row("reporter")}.querySelector("[data-card-source]").click()`);
  await waitFor(win, `document.querySelector("[data-past-panel]") && document.querySelector("[data-active]")`, "past transcript at the sentence");
  results.pastOpensAtSentence = await js(win, `document.querySelector("[data-active]").textContent.trim() === ${JSON.stringify(frSentence)} && document.querySelector("h1").textContent.trim() === "France Culture"`);
  await waitFor(win, `document.querySelectorAll("[data-earlier-session]").length === 4`, "Earlier list of four sessions");
  results.earlierCurrent = await js(win, `document.querySelector("[data-earlier-session][data-current]")?.dataset.earlierSession === ${JSON.stringify(frHeard.id)}`);
  results.earlierDays = await js(win, `document.querySelectorAll("[data-earlier-day]").length >= 3 && [...document.querySelectorAll("[data-earlier-day]")].some((d) => d.dataset.earlierDay === "Yesterday")`);
  results.pastReadOnly = await js(win, `![...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Listen") && !document.querySelector("[data-radio-panel]") && !document.querySelector("[data-live-preview]")`);
  results.earlierFrShot = await shot(win, "earlier-fr");

  // Another session from the list.
  await click(win, `[data-earlier-session="${frOther.id}"]`);
  await waitFor(win, `document.querySelector("[data-earlier-session][data-current]")?.dataset.earlierSession === ${JSON.stringify(frOther.id)} && document.body.innerText.includes("Un débat sur l'école.")`, "other session");
  results.otherSession = true;
  await click(win, `[data-earlier-session="${frHeard.id}"]`);
  await waitFor(win, `document.body.innerText.includes("Les syndicats appellent à la grève jeudi.")`, "back to the first session");

  // Click a word: added as a card, from that sentence, without audio (the clip buffer is gone).
  await js(win, `[...document.querySelectorAll("[data-key] .readr-word")].find((w) => w.textContent === "syndicats").click()`);
  await waitFor(win, `[...document.querySelectorAll("button[title='Add to flashcards']")].length`, "dictionary popup");
  await js(win, `document.querySelector("button[title='Add to flashcards']").click()`);
  await waitFor(win, `document.querySelector("[data-save-no-audio]")`, "added without audio");
  results.noAudioNote = await js(win, `document.querySelector("[data-save-no-audio]").textContent.trim() === "No audio for this one"`);
  {
    const d = db();
    const ex = d.prepare("select e.live_sentence_id, e.clip, e.source_kind, e.source_id from card_examples e join cards c on c.id = e.card_id where c.form = 'syndicats'").get();
    results.pastCardNamesSentence = ex?.live_sentence_id === frHeard.ids[3] && ex.clip === null && ex.source_kind === "radio" && ex.source_id === "check-fc";
    d.close();
  }
  await js(win, `document.querySelector("button[title='Close']")?.click()`);

  // ---------------------------------------------------------------- the review screen opens the transcript too
  await click(win, "[data-nav=review]");
  await waitFor(win, `document.querySelector("[data-review-card], [data-review-empty]")`, "review screen");
  for (let i = 0; i < 8 && (await js(win, `document.querySelector("[data-review-form]")?.textContent`)) !== "reporter"; i++) {
    await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))`);
    await waitFor(win, `document.querySelector("[data-revealed]")`, "revealed");
    const before = await js(win, `document.querySelector("[data-review-card]").dataset.reviewCard`);
    await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }))`);
    await waitFor(win, `document.querySelector("[data-review-card]")?.dataset.reviewCard !== ${JSON.stringify(before)}`, "next card");
  }
  await js(win, `window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))`);
  await waitFor(win, `document.querySelector("[data-review-source][data-review-session]")`, "radio card's source");
  await click(win, "[data-review-source]");
  await waitFor(win, `document.querySelector("[data-past-panel]") && document.querySelector("[data-active]")?.textContent.trim() === ${JSON.stringify(frSentence)}`, "review opens the past transcript");
  results.reviewOpensSession = true;

  // ---------------------------------------------------------------- Earlier beside the live station
  const stream = radioStream();
  if (stream) {
    const server = await serveAudio(stream);
    const url = `http://127.0.0.1:${server.address().port}/stream.mp3`;
    await js(win, `window.readr.saveStation(${JSON.stringify({ id: "check-fc", name: "France Culture", url, homepage: "", favicon: "", country: "", countrycode: "", tags: [], bitrate: 32, hls: false, languages: ["fr"], codec: "MP3" })}, "fr")`);
    await js(win, `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Add article").click()`);
    await sleep(300);
    await js(win, `(() => { const i = document.querySelector("input[placeholder^='Paste']"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ${JSON.stringify(url)}); i.dispatchEvent(new Event("input", { bubbles: true })); i.form.requestSubmit(); })()`);
    await waitFor(win, `document.querySelector("[data-radio-panel] [data-earlier]") && document.querySelectorAll("[data-radio-panel] [data-earlier-session]").length === 4`, "Earlier in the station's panel", 15000);
    results.earlierInRadioPanel = true;
    results.earlierRadioPanelShot = await shot(win, "earlier-fr-live");
    await click(win, `[data-radio-panel] [data-earlier-session="${frOther.id}"]`);
    await waitFor(win, `document.querySelector("[data-past-panel]") && document.body.innerText.includes("Un débat sur l'école.")`, "past session from the live panel");
    results.earlierFromRadioPanel = true;

    // With the settings panel closed (as the reader keeps it): Earlier from the transcript's header,
    // a session, and Back to live.
    await click(win, "[data-back-to-live]");
    await waitFor(win, `document.querySelector("[data-live-preview]") && !document.querySelector("[data-back-to-live]")`, "back to the live transcript");
    results.backToLive = true;
    await click(win, "button[title='Reading settings']");
    await waitFor(win, `!document.querySelector("[data-radio-panel]")`, "settings panel closed");
    await click(win, "[data-header-actions] [data-earlier-toggle]");
    await waitFor(win, `document.querySelectorAll("[data-earlier-popover] [data-earlier-session]").length === 4`, "Earlier from the station's header");
    results.earlierFromStationView = true;
    results.earlierStationViewShot = await shot(win, "earlier-fr-station");
    await click(win, `[data-earlier-popover] [data-earlier-session="${frHeard.id}"]`);
    await waitFor(win, `document.querySelector("[data-back-to-live]") && !document.querySelector("[data-earlier-popover]") && document.body.innerText.includes("Les syndicats appellent à la grève jeudi.")`, "a past session from the header");
    results.pastFromStationView = await js(win, `Boolean(document.querySelector("[data-header-actions] [data-earlier-toggle]"))`);
    await click(win, "[data-back-to-live]");
    await waitFor(win, `document.querySelector("[data-live-preview]") && !document.querySelector("[data-back-to-live]")`, "back to live again");
    results.backToLiveFromHeader = true;
    await click(win, "button[title='Reading settings']");
    await waitFor(win, `document.querySelector("[data-radio-panel]")`, "settings panel open again");
    await js(win, `document.querySelector("[data-radio-stop]")?.click()`);
  }

  // ---------------------------------------------------------------- Arabic
  await click(win, "[data-nav=cards]");
  await chooseLang(win, "ar");
  await waitFor(win, `document.querySelectorAll("[data-card]").length === 2 && document.querySelector("[data-cards-total]").textContent.replace(/[\\u2068\\u2069]/g, "") === "2 cards in Arabic"`, "Arabic cards");
  results.arabicRtl = await js(win, `[...document.querySelectorAll("[data-card-form]")].every((e) => e.dir === "rtl" && e.lang === "ar")`);
  await js(win, `${row("مفاوضات")}.querySelector("[data-card-toggle]").click()`);
  await waitFor(win, `${row("مفاوضات")}.querySelector("[data-card-example] mark")`, "Arabic example");
  results.noTranscriptPanelOnCards = await js(win, `!document.querySelector("[data-past-panel]")`);
  results.arabicMark = await js(win, `${row("مفاوضات")}.querySelector("[data-card-example] mark").textContent === "المفاوضات"`);
  // Only the sentence runs right to left: the row, its play button and its English line (source · date ↗, No audio) keep the chrome's order, at the left.
  results.arabicRowNotMirrored = await js(win, `(() => {
    const ex = ${row("مفاوضات")}.querySelector("[data-card-example]");
    const p = ex.querySelector("p[dir=rtl]");
    const col = p.parentElement.getBoundingClientRect();
    const line = ex.querySelector("[data-card-source]").parentElement;
    const first = line.firstElementChild.getBoundingClientRect();
    const play = ex.querySelector("[data-card-play]");
    return getComputedStyle(ex).flexDirection === "row" && getComputedStyle(p.parentElement).textAlign !== "right"
      && getComputedStyle(line).direction === "ltr" && getComputedStyle(line).justifyContent !== "flex-end" && first.left <= col.left + 1
      && (!play || play.getBoundingClientRect().left >= col.right - 1) && getComputedStyle(p).direction === "rtl";
  })()`);
  results.cardsArShot = await shot(win, "cards-ar");
  await js(win, `${row("مفاوضات")}.querySelector("[data-card-source]").click()`);
  await waitFor(win, `document.querySelector("[data-past-panel]") && document.querySelector("[data-active]")`, "Arabic past transcript");
  results.arabicPast = await js(win, `document.querySelector("[data-active]").textContent.trim() === ${JSON.stringify(arSentence)} && document.querySelectorAll("[data-earlier-session]").length === 2`);
  results.earlierArShot = await shot(win, "earlier-ar");
}

run()
  .then(() => {
    finish(app, "E2E_CARDS_RESULTS", results);
  })
  .catch((err) => {
    console.log("E2E_CARDS_FAILED " + err.message + " " + JSON.stringify(results));
    app.exit(1);
  });
