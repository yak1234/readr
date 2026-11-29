import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../electron/db/index";
import * as activity from "../electron/activity";
import { endSession, startSession } from "../electron/live-history";

const open = () => openDb(join(mkdtempSync(join(tmpdir(), "readr-activity-")), "readr.db"));
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m);

test("today is empty with no activity", async () => {
  const db = await open();
  try {
    assert.deepEqual(await activity.today(db, at(9, 12)), { reviews: 0, listenMinutes: 0 });
  } finally {
    await db.destroy();
  }
});

test("today counts reviews and listening minutes; articles are recorded but not counted", async () => {
  const db = await open();
  try {
    await activity.record(db, "review", "card-1", 1, at(9, 9));
    await activity.record(db, "review", "card-2", 1, at(9, 9, 1));
    await activity.record(db, "listen", "session-1", 12.4, at(9, 10));
    await activity.record(db, "listen", "session-2", 3.3, at(9, 11));
    await activity.record(db, "article", "article-1", 1, at(9, 11));
    assert.deepEqual(await activity.today(db, at(9, 12)), { reviews: 2, listenMinutes: 16 });
    const rows = await db.selectFrom("activity").selectAll().orderBy("at").execute();
    assert.deepEqual(rows.map((r) => [r.kind, r.ref, r.amount]), [["review", "card-1", 1], ["review", "card-2", 1], ["listen", "session-1", 12.4], ["listen", "session-2", 3.3], ["article", "article-1", 1]]);
  } finally {
    await db.destroy();
  }
});

test("today respects the 4 AM rollover", async () => {
  const db = await open();
  try {
    await activity.record(db, "review", "late", 1, at(9, 3, 59)); // still the 8th's study day
    await activity.record(db, "review", "early", 1, at(9, 4, 0)); // the 9th's
    await activity.record(db, "listen", "night", 30, at(9, 2)); // the 8th's
    await activity.record(db, "review", "tomorrow", 1, at(10, 4, 0)); // the 10th's
    assert.deepEqual(await activity.today(db, at(9, 3, 59)), { reviews: 1, listenMinutes: 30 });
    assert.deepEqual(await activity.today(db, at(9, 4, 0)), { reviews: 1, listenMinutes: 0 });
    assert.deepEqual(await activity.today(db, at(10, 3, 0)), { reviews: 1, listenMinutes: 0 });
    assert.deepEqual(await activity.today(db, at(10, 4, 0)), { reviews: 1, listenMinutes: 0 });
  } finally {
    await db.destroy();
  }
});

test("record refuses an unknown kind or a meaningless amount", async () => {
  const db = await open();
  try {
    await assert.rejects(activity.record(db, "nap" as activity.ActivityKind, null, 1, at(9, 9)));
    await assert.rejects(activity.record(db, "listen", null, Number.NaN, at(9, 9)));
    await assert.rejects(activity.record(db, "listen", null, -1, at(9, 9)));
  } finally {
    await db.destroy();
  }
});

test("ending a live session says how long it lasted, once", async () => {
  const db = await open();
  try {
    const id = await startSession(db, { kind: "radio", stationId: "bfm", stationName: "BFM", lang: "fr" }, at(9, 10));
    assert.equal(await endSession(db, id, at(9, 10, 25)), 25 * 60_000);
    assert.equal(await endSession(db, id, at(9, 11)), null, "already ended");
    assert.equal(await endSession(db, "no-such-session", at(9, 11)), null);
  } finally {
    await db.destroy();
  }
});
