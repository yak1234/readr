// End-to-end check of the source pages: Le Monde, Courrier International and الجزيرة each open as a newspaper
// page, section by section. The sources' feeds, homepages and articles are served from fixtures (headlines
// written for the tests) through the news session, so nothing reaches the network. A French and an Arabic
// section's feed fail at first, and their blocks say so with Retry, in left-to-right English. Runs hidden, against its own temporary userData; saves screenshots.
//
//   npm run build && npx electron tests/e2e/source-harness.js [outDir]

const { app, BrowserWindow, ipcMain, session } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { page, sleep, js, waitFor, screenshots, finish, chooseLang } = require("./fixtures");
const en = require("../../src/i18n/en.json");
const q = JSON.stringify;

const outDir = path.resolve(process.argv[process.argv.length - 1].endsWith(".js") ? path.join(os.tmpdir(), "readr-source-pages") : process.argv[process.argv.length - 1]);
fs.mkdirSync(outDir, { recursive: true });
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "readr-e2e-source-")));
process.env.READR_NO_SIDECAR = "1";
process.env.READR_HIDDEN = "1";
process.env.READR_SIDECAR_PORT = "18795"; // nothing listens: never a running Readr's real servers
process.env.READR_TTS_PORT = "18796";
process.env.READR_RADIO_BROWSER = "http://127.0.0.1:9";
process.env.READR_LLAMA_SERVER = "/nonexistent/llama-server";
app.dock?.hide();

const results = {};
const shot = screenshots(outDir);

// --- Fixture feeds ---------------------------------------------------------------------------------------

/** A calm picture: a muted wash with a horizon, as an SVG data URL (the page allows data: images). */
const PALETTE = [["#C9D6DF", "#52616B"], ["#E3D5C3", "#8C6E54"], ["#D7E2D0", "#5B7553"], ["#E6DCCD", "#A0806A"], ["#D5D8E6", "#5C6380"], ["#E8D9D3", "#9A6B5F"]];
const picture = (n) => {
  const [sky, land] = PALETTE[n % PALETTE.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="${sky}"/><circle cx="${140 + (n * 97) % 360}" cy="120" r="46" fill="#F4EFE6" opacity="0.8"/><path d="M0 ${250 - (n % 3) * 20} Q 200 ${200 + (n % 4) * 15} 380 250 T 640 ${230 + (n % 2) * 30} V360 H0Z" fill="${land}" opacity="0.85"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
};

const NOW = Date.now();
/** RSS 2.0 with Media RSS pictures; `items` are [slug, title, standfirst, hoursAgo, picture?]. */
function rss(base, title, items) {
  const item = ([slug, t, d, hours, pic]) => `<item><title><![CDATA[${t}]]></title><link>${base}${slug}.html</link>
    <description><![CDATA[${d}]]></description><pubDate>${new Date(NOW - hours * 3_600_000).toUTCString()}</pubDate>
    ${pic === undefined ? "" : `<media:content url="${picture(pic)}" medium="image" width="644" height="322"/>`}</item>`;
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>${title}</title>${items.map(item).join("\n")}</channel></rss>`;
}

const LM = "https://www.lemonde.fr/";
/** A story in both À la une and International: shown once, in the first. */
const SHARED = ["international/article/2026/11/09/sommet-climat", "Au sommet sur le climat, les pays du Sud réclament des engagements chiffrés", "Les négociations reprennent ce lundi, sous la pression des États insulaires.", 1.5, 0];
const FEEDS = {
  [`${LM}rss/une.xml`]: rss(LM, "Le Monde — À la une", [
    SHARED,
    ["politique/article/2026/11/09/budget", "Budget : le gouvernement cherche une majorité pour le vote de mardi", "Les discussions se poursuivent avec les groupes du centre.", 2, 1],
    ["societe/article/2026/11/09/ecoles", "Dans les écoles rurales, la fermeture des classes inquiète les parents", "Une centaine de communes sont concernées à la rentrée prochaine.", 3, 2],
    ["culture/article/2026/11/09/musee", "Un musée de Marseille rouvre après trois ans de travaux", "La collection de photographies a été entièrement restaurée.", 4, 3],
    ["economie/article/2026/11/09/energie", "Le prix de l'électricité devrait baisser au premier trimestre", "La régulation attend une détente sur les marchés de gros.", 5, 4],
    ["sciences/article/2026/11/09/glaciers", "Les glaciers des Alpes ont perdu un dixième de leur volume en deux ans", "Une étude publiée ce matin mesure un recul sans précédent.", 6, 5],
    ["sport/article/2026/11/09/rugby", "Rugby : le XV de France prépare sa tournée d'automne", "Le sélectionneur a dévoilé une liste de trente-deux joueurs.", 7],
    ["idees/article/2026/11/09/tribune", "« La ville de demain se construit avec ses habitants »", "Une tribune d'urbanistes sur la concertation locale.", 8],
    ["planete/article/2026/11/09/forets", "Les forêts françaises face à la sécheresse : un été décisif", "Les gestionnaires replantent des essences plus résistantes.", 9, 0],
    ["campus/article/2026/11/09/etudiants", "Le logement étudiant reste la première dépense des jeunes", "Les loyers ont encore augmenté dans les villes universitaires.", 10, 1],
    ["pixels/article/2026/11/09/jeux", "Le jeu vidéo indépendant français s'exporte de mieux en mieux", "Trois studios lyonnais racontent leur succès à l'étranger.", 11, 2],
  ]),
  [`${LM}international/rss_full.xml`]: rss(LM, "Le Monde — International", [
    ["international/article/2026/11/09/elections", "Au Brésil, une campagne municipale sous haute tension", "Les candidats sillonnent les quartiers de São Paulo.", 1, 3],
    SHARED,
    ["international/article/2026/11/09/japon", "Au Japon, la natalité au plus bas depuis un siècle", "Le gouvernement promet de nouvelles aides aux familles.", 2.5, 4],
    ["international/article/2026/11/09/afrique", "Au Sénégal, les pêcheurs face à la raréfaction du poisson", "Les pirogues partent de plus en plus loin des côtes.", 3.5, 5],
    ["international/article/2026/11/09/europe", "L'Union européenne s'accorde sur un plan pour le rail", "Des liaisons de nuit doivent relier les capitales d'ici 2030.", 4.5],
    ["international/article/2026/11/09/inde", "En Inde, les villes du Nord étouffent sous la pollution", "Les écoles de New Delhi ferment pour une semaine.", 5.5, 0],
  ]),
};
const COURRIER = "https://www.courrierinternational.com/";
FEEDS[`${COURRIER}feed/all/rss.xml`] = rss(COURRIER, "Courrier international", [
  ["article/vu-du-royaume-uni-greve", "Vu du Royaume-Uni. La grève des cheminots français, un modèle ?", "La presse britannique observe le mouvement social avec curiosité.", 1, 2],
  ["article/vu-d-allemagne-energie", "Vu d'Allemagne. La transition énergétique française en question", "Un quotidien de Munich compare les deux stratégies.", 2, 4],
  ["article/argentine-inflation", "En Argentine, l'inflation recule mais la pauvreté progresse", "Le quotidien Clarín publie une enquête dans la banlieue de Buenos Aires.", 3, 1],
  ["article/coree-du-sud-travail", "En Corée du Sud, la semaine de travail divise le pays", "Le projet de loi relance le débat sur les heures supplémentaires.", 4, 5],
  ["article/canada-forets", "Au Canada, les incendies redessinent la carte des forêts", "Le Globe and Mail cartographie dix ans de feux.", 5, 0],
  ["article/maroc-eau", "Au Maroc, le dessalement de l'eau de mer s'accélère", "Une nouvelle usine doit alimenter Casablanca.", 6],
  ["article/italie-villages", "En Italie, des villages vendent leurs maisons pour un euro", "La presse locale suit les nouveaux habitants.", 7, 3],
]);
const AJ = "https://www.aljazeera.net/";
const AJ_FEED = `${AJ}aljazeerarss/a7c186be-1baa-4bd4-9d80-a84db769f779/73d0e1b4-532f-45ef-b135-bfdff8b8cab9`;
// Like the real feed: no pictures. The newest story leads as a headline.
let ajUp = false;
FEEDS[AJ_FEED] = rss(AJ, "الجزيرة نت", [
  ["news/2026/11/9/archives", "باحثون يرقمنون أرشيف الصحافة الجزائرية القديمة", "يعمل فريق من الباحثين على حفظ آلاف الصفحات المنشورة في القرن الماضي.", 1],
  ["news/2026/11/9/climate", "قمة المناخ تستأنف أعمالها وسط مطالب بتمويل الدول النامية", "تطالب الدول الجزرية بالتزامات واضحة ومحددة بالأرقام.", 2],
  ["news/2026/11/9/rail", "الاتحاد الأوروبي يتفق على خطة لتطوير السكك الحديدية", "قطارات ليلية تربط العواصم الأوروبية بحلول عام 2030.", 3],
  ["news/2026/11/9/fishing", "صيادو السنغال يواجهون تراجع الثروة السمكية", "تبتعد القوارب أكثر فأكثر عن السواحل بحثا عن الأسماك.", 4],
  ["news/2026/11/9/water", "المغرب يسرع مشاريع تحلية مياه البحر", "محطة جديدة لتزويد الدار البيضاء بمياه الشرب.", 5],
  ["news/2026/11/9/schools", "إغلاق المدارس في نيودلهي بسبب تلوث الهواء", "السلطات تعلق الدراسة لمدة أسبوع.", 6],
]);
/** A followed section whose feed is down until a check brings it back. */
const POLITIQUE = `${LM}politique/rss_full.xml`;
let politiqueUp = false;
FEEDS[POLITIQUE] = rss(LM, "Le Monde — Politique", [
  ["politique/article/2026/11/09/senat", "Au Sénat, la réforme des retraites revient en deuxième lecture", "Les sénateurs ont déposé plus de deux cents amendements.", 1.2, 1],
  ["politique/article/2026/11/09/regions", "Les présidents de région demandent davantage de compétences", "Une lettre commune est adressée au premier ministre.", 2.2, 3],
]);
/** What was asked for, for diagnosis. */
const asked = [];

/** Answers the news session's https requests from the fixtures: feeds, Courrier's homepage (which advertises its
 * feed), and any article as the test article. Nothing else exists. */
function serveFixtures(ses) {
  ses.protocol.handle("https", (req) => {
    const url = req.url;
    asked.push(url);
    const xml = (body) => new Response(body, { headers: { "content-type": "application/rss+xml; charset=utf-8" } });
    if ((url === POLITIQUE && !politiqueUp) || (url === AJ_FEED && !ajUp)) return new Response("unavailable", { status: 503 });
    if (FEEDS[url]) return xml(FEEDS[url]);
    if (url === COURRIER) return new Response(`<!doctype html><html><head><link rel="alternate" type="application/rss+xml" href="/feed/all/rss.xml"></head><body></body></html>`, { headers: { "content-type": "text/html" } });
    if (/\.html$/.test(url)) return new Response(page({ paywalled: false }), { headers: { "content-type": "text/html; charset=utf-8" } });
    return new Response("not found", { status: 404 });
  });
}

// --- Checks ----------------------------------------------------------------------------------------------

const onSource = (name) => `document.querySelector("[data-page=source] [data-source-title]")?.textContent === ${q(name)}`;
const sections = `[...document.querySelectorAll("[data-source-section]")]`;
const headings = `${sections}.map((s) => s.querySelector("[data-section-heading]").textContent)`;

async function openSource(win, name) {
  await js(win, `document.querySelector(${q(`[data-group=articles] [data-source-name=${q(name)}]`)}).click()`);
  await waitFor(win, onSource(name), `${name}'s page`);
}

/** Home after signing in: the stories are fetched again under the new session, and Home shows them, never "nothing to read". */
async function homeAfterSignIn(win) {
  const r = (results.homeAfterSignIn = {});
  const stories = `document.querySelectorAll("[data-home-lang=fr] [data-story-title]").length`;
  await js(win, `document.querySelector("[data-nav=home]").click()`);
  await waitFor(win, `${stories} > 0`, "Home's stories");
  // The sign-in window stands in: it opens and is closed at once.
  let signIns = 0;
  ipcMain.removeHandler("login");
  ipcMain.handle("login", () => void signIns++);
  const fetchesOfUne = () => asked.filter((u) => u === `${LM}rss/une.xml`).length;
  const before = fetchesOfUne();
  r.signInClicked = await js(win, `(() => { const b = [...document.querySelectorAll("button.readr-outline")].find((x) => x.textContent.trim() === "Le Monde"); b?.click(); return Boolean(b); })()`);
  await waitFor(win, `${stories} > 0 && !document.querySelector("[data-home-lang=fr]").textContent.includes(${q(en.home.nothingToRead)})`, "Home's stories after signing in", 10000).catch(() => undefined);
  await sleep(1500);
  r.signedIn = signIns === 1;
  r.storiesFetchedAgain = fetchesOfUne() > before;
  r.storiesShown = await js(win, `${stories} > 0 && !document.body.innerText.includes(${q(en.home.nothingToRead)})`);
  await shot(win, "home-after-sign-in");
}

async function leMonde(win) {
  const r = (results.leMonde = {});
  await openSource(win, "Le Monde");
  await waitFor(win, `${sections}.length >= 2 && ${sections}.every((s) => s.dataset.status !== "loading")`, "Le Monde's sections");
  r.twoSectionHeadings = await js(win, `JSON.stringify(${headings}) === JSON.stringify(["À la une", "International"])`);
  r.leadWithPicture = await js(win, `(() => { const l = document.querySelector("[data-source-section] [data-story=lead]"); return Boolean(l?.querySelector("img")) && l.querySelector("[data-story-title]").textContent.length > 10; })()`);
  r.eachSectionLed = await js(win, `${sections}.every((s) => s.querySelector("[data-story-lead]"))`);
  // The story in both sections is printed once, in À la une.
  r.sharedOnce = await js(win, `[...document.querySelectorAll("[data-story-title]")].filter((t) => t.textContent.startsWith("Au sommet sur le climat")).length === 1
    && document.querySelector("[data-source-section=lemonde-une]").textContent.includes("Au sommet sur le climat")`);
  r.titleOwnLanguage = await js(win, `(() => { const h = document.querySelector("[data-source-title]"); return h.lang === "fr" && getComputedStyle(h).direction === "ltr"; })()`);
  r.sectionsControl = await js(win, `document.querySelector("[data-source-sections]")?.textContent === ${q(en.sourcePage.sections)}`);
  r.noStoryListInSidebar = await js(win, `!document.querySelector("aside [data-article-title]")`);
  r.picturesLazy = await js(win, `[...document.querySelectorAll("[data-page=source] img")].every((i) => i.loading === "lazy" && i.decoding === "async")`);
  await shot(win, "source-lemonde");

  // Refresh fetches every section of the source again, its stories staying up meanwhile.
  const fetchesOfUne = () => asked.filter((u) => u === `${LM}rss/une.xml`).length;
  const before = fetchesOfUne();
  await js(win, `document.querySelector("[data-source-refresh]").click()`);
  await waitFor(win, `!document.querySelector("[data-source-refresh]").disabled`, "refresh done");
  r.refreshFetchesAgain = fetchesOfUne() > before && (await js(win, `document.querySelectorAll("[data-source-section] [data-story-lead]").length === 2`));

  // Follow Politique, whose feed is down: its block says so with Retry, the others are untouched.
  await js(win, `document.querySelector("[data-source-sections]").click()`);
  await waitFor(win, `document.querySelector("[data-section-picker] [data-section=lemonde-politique]")`, "section picker");
  await js(win, `document.querySelector("[data-section-picker] [data-section=lemonde-politique]").click()`);
  await js(win, `[...document.querySelectorAll("[data-section-picker] button")].find((b) => b.textContent.trim() === ${q(en.sectionPicker.done)}).click()`);
  await waitFor(win, `document.querySelector("[data-source-section=lemonde-politique][data-status=failed]")`, "Politique failing");
  r.failedSectionCalm = await js(win, `(() => {
    const f = document.querySelector("[data-source-section=lemonde-politique] [data-section-failed]");
    return f.textContent.includes(${q(en.sourcePage.failed)}) && [...f.querySelectorAll("button")].some((b) => b.textContent === ${q(en.sourcePage.retry)});
  })()`);
  r.othersStillShown = await js(win, `document.querySelectorAll("[data-source-section][data-status=ready] [data-story-lead]").length === 2`);
  await js(win, `document.querySelector("[data-source-section=lemonde-politique]").scrollIntoView()`);
  await shot(win, "source-lemonde-failed-section");
  politiqueUp = true;
  await js(win, `[...document.querySelectorAll("[data-source-section=lemonde-politique] button")].find((b) => b.textContent === ${q(en.sourcePage.retry)}).click()`);
  await waitFor(win, `document.querySelector("[data-source-section=lemonde-politique][data-status=ready] [data-story=card]")`, "Politique after Retry");
  r.retryLoads = true;

  // A section row in the sidebar opens the page at that section.
  await js(win, `document.querySelector("main").scrollTop = 0`);
  await js(win, `document.querySelector("[data-nav='feed:lemonde-international']").click()`);
  await sleep(600);
  r.sectionRowScrolls = await js(win, `(() => { const s = document.querySelector("[data-source-section=lemonde-international]").getBoundingClientRect().top; const m = document.querySelector("main").getBoundingClientRect().top; return document.querySelector("main").scrollTop > 0 && Math.abs(s - m) < 40; })()`);
  r.sectionRowSelected = await js(win, `document.querySelector("[data-nav='feed:lemonde-international']").style.fontWeight === "500"`);

  // A story opens as an article.
  await js(win, `document.querySelector("[data-source-section=lemonde-une] [data-story=lead]").click()`);
  await waitFor(win, `document.querySelector("h1")?.textContent.includes("archives oubliées")`, "story opened");
  r.storyOpens = true;
  r.noListBesideArticle = await js(win, `!document.querySelector("aside [data-article-title]")`);
}

async function courrier(win) {
  const r = (results.courrier = {});
  await openSource(win, "Courrier International");
  await waitFor(win, `${sections}.length === 1 && ${sections}[0].dataset.status === "ready"`, "Courrier's section");
  // One section followed of the many Courrier offers: it keeps its own name.
  await waitFor(win, `${headings}[0] === "Tous les articles"`, "Courrier's section named");
  r.oneOfManyKeepsName = true;
  r.lead = await js(win, `Boolean(document.querySelector("[data-story=lead] img"))`);
  await shot(win, "source-courrier");
  // Every section unticked: the page says so, with the Sections control, never blank.
  await js(win, `document.querySelector("[data-source-sections]").click()`);
  await waitFor(win, `document.querySelectorAll("[data-section-picker] [data-section]").length > 1`, "Courrier's picker");
  await js(win, `[...document.querySelectorAll("[data-section-picker] [data-section][aria-checked=true]")].forEach((b) => b.click())`);
  await js(win, `[...document.querySelectorAll("[data-section-picker] button")].find((b) => b.textContent.trim() === ${q(en.sectionPicker.done)}).click()`);
  await waitFor(win, `document.querySelector("[data-source-empty]")`, "no sections followed");
  r.noSectionsExplained = await js(win, `(() => { const e = document.querySelector("[data-source-empty]"); return e.textContent.replace(/[\u2068\u2069]/g, "").includes("You don't follow any section of Courrier International yet.") && [...e.querySelectorAll("button")].some((b) => b.textContent === ${q(en.sourcePage.sections)}); })()`);
  await shot(win, "source-courrier-no-sections");
}

async function alJazeera(win) {
  const r = (results.alJazeera = {});
  await chooseLang(win, "ar");
  await openSource(win, "الجزيرة");
  // Its feed down: the calm error and Retry stay English chrome, left to right, at the left.
  await waitFor(win, `${sections}.length === 1 && ${sections}[0].dataset.status === "failed"`, "Al Jazeera failing");
  r.failedLtr = await js(win, `(() => { const f = document.querySelector("[data-section-failed]"); const page = document.querySelector("[data-page=source] [data-source-section]").getBoundingClientRect(); return getComputedStyle(f).direction === "ltr" && f.textContent.includes(${q(en.sourcePage.failed)}) && Math.abs(f.getBoundingClientRect().left - page.left) < 2 && f.querySelector("button").getBoundingClientRect().left < page.left + page.width / 2; })()`);
  await shot(win, "source-aljazeera-failed");
  ajUp = true;
  await js(win, `[...document.querySelectorAll("[data-section-failed] button")].find((b) => b.textContent === ${q(en.sourcePage.retry)}).click()`);
  await waitFor(win, `${sections}.length === 1 && ${sections}[0].dataset.status === "ready"`, "Al Jazeera's section");
  r.titleRtl = await js(win, `(() => { const h = document.querySelector("[data-source-title]"); return h.lang === "ar" && getComputedStyle(h).direction === "rtl"; })()`);
  r.storiesRtl = await js(win, `getComputedStyle(document.querySelector("[data-story=lead] [data-story-title]")).direction === "rtl"`);
  // No pictures in its feed: the newest story leads as a headline.
  r.headlineLead = await js(win, `document.querySelector("[data-story=lead] [data-story-title]")?.textContent.startsWith("باحثون")`);
  // It offers a single feed: "Latest", English chrome, left to right and at the left.
  // (Known once its sections are discovered, the first time a few seconds; its own name until then.)
  await waitFor(win, `JSON.stringify(${headings}) === JSON.stringify([${q(en.sourcePage.latest)}])`, "Al Jazeera's Latest");
  r.latestHeading = true;
  r.latestLtrLeft = await js(win, `(() => {
    const h = document.querySelector("[data-section-heading]");
    const text = document.createRange(); text.selectNodeContents(h);
    return getComputedStyle(h).direction === "ltr" && Math.abs(text.getBoundingClientRect().left - h.getBoundingClientRect().left) < 2;
  })()`);
  r.chromeLtr = await js(win, `getComputedStyle(document.querySelector("[data-sidebar]")).direction === "ltr" && getComputedStyle(document.querySelector("[data-source-sections]")).direction === "ltr"`);
  await shot(win, "source-aljazeera");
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
  await js(win, `window.readr.addCatalogSource("aljazeera-ar")`);
  win.webContents.reload();
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  await waitFor(win, `document.querySelector("[data-group=articles] [data-source-name='Le Monde']")`, "sources in the sidebar");

  await homeAfterSignIn(win);
  await leMonde(win);
  await courrier(win);
  await alJazeera(win);
}

run()
  .then(() => finish(app, "SOURCE_RESULTS", results))
  .catch((err) => {
    console.log("SOURCE_FAILED " + err.message + " " + JSON.stringify(results) + " asked: " + JSON.stringify(asked.slice(-12)));
    app.exit(1);
  });
