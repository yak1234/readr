// What the end-to-end harnesses share: a Le Monde-shaped test article (original text written for the
// tests) plus a paywalled variant, served from a local HTTP server during the smoke test; and the
// helpers that drive a window, take its screenshots and turn the checks into an exit code.

const fs = require("node:fs");
const path = require("node:path");

const paragraphs = [
  "À Alger, les archives de la presse coloniale racontent une histoire que les manuels scolaires ont longtemps simplifiée. M. Benali, conservateur à la Bibliothèque nationale, consacre ses journées à les numériser.",
  "Les journaux de l'époque mêlaient le français et l'arabe. Certains titres paraissaient même dans les deux langues, page après page, pour toucher des lecteurs très différents.",
  "Aujourd'hui, une équipe de chercheurs utilise l'intelligence artificielle pour transcrire ces pages abîmées. Le travail avance lentement, mais les premiers résultats sont encourageants.",
  "« Chaque numéro est un témoignage », explique la directrice du projet. Elle espère ouvrir la collection au public avant la fin de l'année.",
  "En 2024, le ministère avait été mis en cause par plusieurs historiens.",
];

const translations = {
  "Les archives oubliées de la presse algérienne": "The forgotten archives of the Algerian press",
  [paragraphs[0].split(". M.")[0] + "."]: "In Algiers, the archives of the colonial press tell a story that school textbooks long simplified.",
  "M. Benali, conservateur à la Bibliothèque nationale, consacre ses journées à les numériser.": "Mr. Benali, a curator at the National Library, spends his days digitizing them.",
  "Les journaux de l'époque mêlaient le français et l'arabe.": "The newspapers of the time mixed French and Arabic.",
  "Certains titres paraissaient même dans les deux langues, page après page, pour toucher des lecteurs très différents.": "Some titles even appeared in both languages, page after page, to reach very different readers.",
  "Aujourd'hui, une équipe de chercheurs utilise l'intelligence artificielle pour transcrire ces pages abîmées.": "Today, a team of researchers is using artificial intelligence to transcribe these damaged pages.",
  "Le travail avance lentement, mais les premiers résultats sont encourageants.": "The work is moving slowly, but the first results are encouraging.",
  "« Chaque numéro est un témoignage », explique la directrice du projet.": "“Every issue is a testimony,” explains the project's director.",
  "Elle espère ouvrir la collection au public avant la fin de l'année.": "She hopes to open the collection to the public before the end of the year.",
  "En 2024, le ministère avait été mis en cause par plusieurs historiens.": "In 2024, the ministry had been called into question by several historians.",
  // A selection, translated in its sentence (the right-click menu).
  "mis en cause": "called into question",
  "mettre en cause": "to call into question",
};

function page({ paywalled }) {
  const body = paywalled ? paragraphs.slice(0, 1) : paragraphs;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<title>Les archives oubliées de la presse algérienne</title>
<meta property="og:title" content="Les archives oubliées de la presse algérienne">
<meta property="og:description" content="Des chercheurs numérisent des milliers de pages publiées pendant la période coloniale.">
<meta property="og:site_name" content="Le Monde.fr">
<meta property="article:published_time" content="2026-11-06T08:30:00+01:00">
<meta name="author" content="Claire Dumas">
</head><body>
<header><nav>Menu · Rubriques · S'abonner</nav></header>
<main><article class="article">
  <h1>Les archives oubliées de la presse algérienne</h1>
  <section class="article__content">
    ${body.map((p) => `<p class="article__paragraph">${p}</p>`).join("\n")}
    <p>Lire aussi | Un autre article sans rapport</p>
    ${paywalled ? '<div class="article__status">Il vous reste 80% de cet article à lire. La suite est réservée aux abonnés.</div>' : ""}
  </section>
</article>
<aside><h3>Les plus lus</h3><ul><li>Autre chose</li></ul></aside></main>
<footer>© Le Monde</footer>
</body></html>`;
}

/** An Arabic article (original text written for the tests), for checking right-to-left content in the English chrome. */
function arabicPage() {
  const body = [
    "يعمل فريق من الباحثين في الجزائر على رقمنة أرشيف الصحافة القديمة. ويقول المشرفون إن العمل يتقدم ببطء لكنه يكشف تفاصيل مهمة عن تاريخ البلاد.",
    "كانت الصحف في تلك الفترة تصدر باللغتين العربية والفرنسية. وكان بعضها يخصص صفحات كاملة لأخبار المدن الصغيرة والقرى البعيدة.",
    "يستخدم الفريق برامج حديثة لقراءة الصفحات التالفة. وتقول مديرة المشروع إن كل عدد يحمل شهادة على حياة الناس اليومية في ذلك الزمن.",
    "ويأمل الباحثون أن يفتحوا المجموعة للجمهور قبل نهاية العام. وقد تلقى المشروع دعما من عدة جامعات ومكتبات وطنية في المنطقة.",
  ];
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>أرشيف الصحافة الجزائرية المنسي</title>
<meta property="og:title" content="أرشيف الصحافة الجزائرية المنسي">
<meta property="og:description" content="الباحثون يرقمنون آلاف الصفحات المنشورة خلال الحقبة الاستعمارية.">
<meta property="og:site_name" content="الجزيرة نت">
<meta property="article:published_time" content="2026-11-06T08:30:00+01:00">
<meta name="author" content="سارة منصور">
</head><body><main><article>
  <h1>أرشيف الصحافة الجزائرية المنسي</h1>
  ${body.map((p) => `<p>${p}</p>`).join("\n")}
</article></main></body></html>`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs `code` in the window's page and resolves with its (awaited) value. */
const js = (win, code) => win.webContents.executeJavaScript(code, true);

/** The language the title bar's menu shows ("" until one is known). */
const CURRENT_LANG = `(document.querySelector("[data-language-menu]")?.dataset.lang ?? "")`;

/** Opens the title bar's language menu (Radix opens it on pointer down) and waits for its items. */
async function openLanguageMenu(win) {
  if (!(await js(win, `Boolean(document.querySelector("[role=menu]"))`)))
    await js(win, `document.querySelector("[data-language-menu]").dispatchEvent(new PointerEvent("pointerdown", { button: 0, ctrlKey: false, bubbles: true, cancelable: true }))`);
  await waitFor(win, `document.querySelector("[role=menu] [data-lang]")`, "language menu");
}

/** Chooses a language that has content from the menu, and waits for the menu to close. */
async function chooseLang(win, code) {
  await openLanguageMenu(win);
  await js(win, `document.querySelector("[role=menu] [data-lang=${code}]").click()`);
  await waitFor(win, `!document.querySelector("[role=menu]") && ${CURRENT_LANG} === ${JSON.stringify(code)}`, `${code} chosen`);
}

/** Adds a language with nothing in it yet through "Add a language…". */
async function addLang(win, code) {
  await openLanguageMenu(win);
  await js(win, `document.querySelector("[role=menu] [data-lang-add]").click()`);
  await waitFor(win, `document.querySelector("[data-lang-option=${code}]")`, `${code} among the languages to add`);
  await js(win, `document.querySelector("[data-lang-option=${code}]").click()`);
  await waitFor(win, `!document.querySelector("[role=menu]") && ${CURRENT_LANG} === ${JSON.stringify(code)}`, `${code} added`);
}

/** Resolves once `predicate` (page code) is truthy; throws after `timeout` ms, naming `label`. */
async function waitFor(win, predicate, label, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await js(win, `Boolean(${predicate})`)) return true;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/** `shot(win, name)`: saves the window as `<outDir>/<name>.png` and returns the file. An invisible
 * window can hand back its last frame, or briefly none at all: it is redrawn first, and retried. */
function screenshots(outDir) {
  return async function shot(win, name) {
    let img;
    win.webContents.invalidate();
    await sleep(500);
    for (let i = 0; i < 10 && !img; i++) img = await win.webContents.capturePage().catch(() => sleep(500).then(() => null));
    if (!img) throw new Error(`screenshot ${name} failed`);
    const file = path.join(outDir, `${name}.png`);
    fs.writeFileSync(file, img.toPNG());
    return file;
  };
}

/** The checks that didn't pass. Every check must be exactly `true`, except screenshots (keys ending
 * in "Shot", whose value is the file); a group of checks (a plain object) is checked key by key. */
function failingChecks(results, prefix = "") {
  return Object.entries(results).flatMap(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return failingChecks(v, `${prefix}${k}.`);
    return v === true || k.endsWith("Shot") ? [] : [`${prefix}${k}`];
  });
}

/** Prints the results under `label` (and the failing checks, if any) and quits: 0 only when all passed. The app
 * quits its own way, so the servers it started stop with it and never hold a later harness's ports; should
 * quitting hang, it is cut short. */
function finish(app, label, results) {
  const failing = failingChecks(results);
  console.log(`${label} ${JSON.stringify(results)}`);
  if (failing.length) console.log(`${label}_FAILING ${failing.join(", ")}`);
  const code = failing.length ? 1 : 0;
  process.exitCode = code;
  setTimeout(() => app.exit(code), 10_000).unref();
  app.quit();
}

module.exports = { page, arabicPage, translations, paragraphs, sleep, js, waitFor, screenshots, failingChecks, finish, CURRENT_LANG, openLanguageMenu, chooseLang, addLang };
