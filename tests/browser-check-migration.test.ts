import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { openDb } from "../electron/db/index";
import { up } from "../electron/db/migrations/0007-remove-browser-check-pages";

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "readr-check-migration-")), "readr.db");

// A check page exactly as Readr saved it.
const CHECK_BODY = JSON.stringify({
  blocks: [
    { type: "p", sentences: ["A required part of this site couldn’t load.", "This may be due to a browser extension, network issues, or browser settings."] },
    { type: "p", sentences: ["is verifying your browser..."] },
  ],
});

test("saved browser-check pages are removed with their translations; articles stay", async () => {
  const db = await openDb(tmpFile());
  const add = (id: string, title: string, body: string) =>
    sql`insert into articles (id, url, lang, title, source, kind, added_at, body_json) values (${id}, ${"https://www.lemonde.fr/" + id}, 'fr', ${title}, 'Le Monde', 'article', 1, ${body})`.execute(db);
  await add("check", "Client Challenge", CHECK_BODY);
  await add("real", "Qui est Gadi Eisenkot ?", JSON.stringify({ blocks: [{ type: "p", sentences: ["Benyamin Nétanyahou pourrait bientôt quitter son poste."] }] }));
  // An article that only shares the title, and a long one that quotes a check: both are articles.
  await add("titled", "Client Challenge", JSON.stringify({ blocks: [{ type: "p", sentences: ["Le défi du client, un roman."] }] }));
  await add("quoting", "Just a moment...", JSON.stringify({ blocks: [{ type: "p", sentences: ["« Checking your browser », affiche l’écran. ".repeat(200)] }] }));
  await sql`insert into translations (article_id, target_lang, sentence, text) values ('check', 'en', 0, 'x'), ('real', 'en', 0, 'b')`.execute(db);

  await up(db as never);
  await up(db as never); // running again changes nothing

  const left = await sql<{ id: string }>`select id from articles order by id`.execute(db);
  assert.deepEqual(left.rows.map((r) => r.id), ["quoting", "real", "titled"]);
  const tr = await sql<{ article_id: string }>`select article_id from translations`.execute(db);
  assert.deepEqual(tr.rows.map((r) => r.article_id), ["real"]);
  await db.destroy();
});
