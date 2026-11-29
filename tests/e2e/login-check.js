// Checks whether Readr's saved session is signed in to Le Monde: extracts
// today's first "À la une" article using a temporary copy of the session
// (deleted afterwards) and reports whether it was paywalled.
//
//   npm run build && npx electron tests/e2e/login-check.js

const { app, session } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const real = path.join(app.getPath("appData"), "Readr", "Partitions", "readr");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "readr-login-check-"));
app.setPath("userData", temp);
app.dock?.hide();

app.whenReady().then(async () => {
  const out = {};
  try {
    if (!fs.existsSync(real)) throw new Error(`No saved session at ${real}`);
    fs.cpSync(real, path.join(temp, "Partitions", "readr"), { recursive: true });
    const ses = session.fromPartition("persist:readr");
    const cookies = await ses.cookies.get({ domain: "lemonde.fr" });
    out.lemondeCookies = cookies.length;
    const rss = await (await ses.fetch("https://www.lemonde.fr/rss/une.xml")).text();
    const url = rss.match(/<link>(https:\/\/www\.lemonde\.fr\/[^<]*\/article\/[^<]*)<\/link>/)?.[1];
    out.url = url;
    const { extractArticle } = require(path.join(__dirname, "..", "..", "dist-electron", "electron", "extract.js"));
    const r = await extractArticle(url, ses);
    out.ok = r.ok;
    out.error = r.error;
    out.paywalled = r.paywalled;
    out.words = r.article ? r.article.blocks.flatMap((b) => b.sentences).join(" ").split(/\s+/).length : 0;
  } catch (e) {
    out.error = String(e.message || e);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  console.log("LOGIN_CHECK " + JSON.stringify(out));
  app.quit();
});
