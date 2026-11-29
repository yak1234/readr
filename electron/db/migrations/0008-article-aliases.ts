import type { Kysely } from "kysely";

/** Other ids an article is found by: an address that redirected to it (its id is its final address's). */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("article_aliases")
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("article_id", "text", (c) => c.notNull().references("articles.id").onDelete("cascade"))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("article_aliases").execute();
}
