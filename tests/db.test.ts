import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Kysely, sql } from 'kysely'
import { Migrator, type Migration } from 'kysely/migration'
import { openDb, withTx } from '../electron/db/index'
import { nodeSqliteDialect } from '../electron/db/node-sqlite-dialect'

const tmpFile = () => join(mkdtempSync(join(tmpdir(), 'readr-db-')), 'readr.db')

const insertCard = (db: Awaited<ReturnType<typeof openDb>>, form = 'chat') =>
  db
    .insertInto('cards')
    .values({
      id: form, lang: 'fr', form, form_key: form, translation: 'cat', definition: null,
      created_at: 1, suspended: 0, fsrs_json: '{}', due: 1, is_new: 1,
    })
    .returning('id')
    .executeTakeFirstOrThrow()

test('opens with WAL and foreign keys', async () => {
  const db = await openDb(tmpFile())
  const jm = await sql<{ journal_mode: string }>`pragma journal_mode`.execute(db)
  const fk = await sql<{ foreign_keys: number }>`pragma foreign_keys`.execute(db)
  const bt = await sql<{ timeout: number }>`pragma busy_timeout`.execute(db)
  assert.equal(jm.rows[0].journal_mode, 'wal')
  assert.equal(fk.rows[0].foreign_keys, 1)
  assert.equal(bt.rows[0].timeout, 3000)
  await db.destroy()
})

test('migrates to the latest version and is idempotent', async () => {
  const file = tmpFile()
  const tables = async () => {
    const db = await openDb(file)
    const r = await db.introspection.getTables()
    await db.destroy()
    return r.map((t) => t.name).sort()
  }
  const first = await tables()
  const second = await tables()
  assert.deepEqual(first, second)
  for (const t of ['activity', 'card_examples', 'cards', 'live_sentences', 'live_sessions', 'meta', 'reviews', 'translations', 'articles'])
    assert.ok(first.includes(t), t)
})

test('deleting a card cascades to examples and reviews', async () => {
  const db = await openDb(tmpFile())
  const { id } = await insertCard(db)
  await db.insertInto('card_examples').values({
    id: 'e1', card_id: id, sentence: 'Le chat dort.', sentence_translation: null, source_kind: 'article',
    source_id: 'a1', source_title: 't', source_url: null, at: 1,
    span_start: 3, span_end: 7, live_sentence_id: null, clip: null,
  }).execute()
  await db.insertInto('reviews').values({ id: 'r1', card_id: id, rating: 3, reviewed_at: 2, log_json: '{}' }).execute()
  await db.deleteFrom('cards').where('id', '=', id).execute()
  const ex = await db.selectFrom('card_examples').selectAll().execute()
  const rv = await db.selectFrom('reviews').selectAll().execute()
  assert.equal(ex.length + rv.length, 0)
  await db.destroy()
})

test('card identity is unique per (lang, form_key)', async () => {
  const db = await openDb(tmpFile())
  await insertCard(db)
  await assert.rejects(insertCard(db))
  await db.destroy()
})

test('withTx rolls back on throw', async () => {
  const db = await openDb(tmpFile())
  await assert.rejects(
    withTx(db, async (trx) => {
      await trx.insertInto('meta').values({ key: 'k', value: 'v' }).execute()
      throw new Error('boom')
    }),
    /boom/,
  )
  const rows = await db.selectFrom('meta').selectAll().execute()
  assert.equal(rows.length, 0)
  await db.destroy()
})

test('a BLOB comes back as the same bytes (Uint8Array)', async () => {
  const db = await openDb(tmpFile())
  await insertCard(db)
  const bytes = Uint8Array.from([0, 1, 127, 128, 255, 0x4f, 0x67, 0x67, 0x53])
  await db
    .insertInto('card_examples')
    .values({
      id: 'e1', card_id: 'chat', sentence: 'Un chat.', sentence_translation: null, source_kind: 'radio',
      source_id: null, source_title: null, source_url: null, at: 1, span_start: null, span_end: null,
      live_sentence_id: null, clip: Buffer.from(bytes),
    })
    .execute()
  const { clip } = await db.selectFrom('card_examples').select('clip').executeTakeFirstOrThrow()
  assert.ok(clip instanceof Uint8Array)
  assert.deepEqual([...clip!], [...bytes])
  await db.destroy()
})

test('a migration that fails halfway leaves nothing behind, and runs again once fixed', async () => {
  const db = new Kysely<any>({ dialect: nodeSqliteDialect(new DatabaseSync(tmpFile())) })
  const first: Migration = { up: async (d) => void (await d.schema.createTable('first').addColumn('id', 'text').execute()) }
  const migrate = (second: Migration) =>
    new Migrator({ db, provider: { getMigrations: async () => ({ '0001-first': first, '0002-second': second }) } }).migrateToLatest()
  const tables = async () => (await db.introspection.getTables()).map((t) => t.name).filter((n) => !n.startsWith('kysely_')).sort()

  const broken = await migrate({
    up: async (d) => {
      await d.schema.createTable('second').addColumn('id', 'text').execute()
      throw new Error('killed halfway')
    },
  })
  assert.match(String(broken.error), /killed halfway/)
  assert.deepEqual(await tables(), [])
  assert.deepEqual(await db.selectFrom('kysely_migration').select('name').execute(), [])

  const fixed = await migrate({ up: async (d) => void (await d.schema.createTable('second').addColumn('id', 'text').execute()) })
  assert.equal(fixed.error, undefined)
  assert.deepEqual(await tables(), ['first', 'second'])
  assert.deepEqual((await db.selectFrom('kysely_migration').select('name').execute()).map((r) => r.name), ['0001-first', '0002-second'])
  await db.destroy()
})
