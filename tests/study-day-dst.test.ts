// The study day turns over at 4 AM on the wall clock, also on days with 23 or 25 hours.
// Its own file: TZ is set before any Date is made.
process.env.TZ = "America/New_York";

import { test } from "node:test";
import assert from "node:assert/strict";

const cards = () => import("../shared/cards");

const inZone = (tz: string, fn: () => void) => {
  process.env.TZ = tz;
  try {
    fn();
  } finally {
    process.env.TZ = "America/New_York";
  }
};

test("spring forward (New York, 8 Mar 2026: 2:00 becomes 3:00)", async () => {
  const { studyDay, studyDayStart, studyDayEnd } = await cards();
  assert.equal(studyDay(new Date(2026, 2, 8, 3, 59)), "2026-03-07");
  assert.equal(studyDay(new Date(2026, 2, 8, 4, 0)), "2026-03-08");
  const now = new Date(2026, 2, 8, 4, 30);
  assert.equal(studyDayStart(now), new Date(2026, 2, 8, 4, 0).getTime());
  assert.ok(studyDayStart(now) <= now.getTime());
  assert.equal(studyDayEnd(now), new Date(2026, 2, 9, 4, 0).getTime());
  // The night before: 3:30 is on the wall clock before 4, so still yesterday's study day.
  const night = new Date(2026, 2, 8, 3, 30);
  assert.equal(studyDayStart(night), new Date(2026, 2, 7, 4, 0).getTime());
  assert.equal(studyDayEnd(night), new Date(2026, 2, 8, 4, 0).getTime());
});

test("fall back (New York, 1 Nov 2026: 2:00 becomes 1:00)", async () => {
  const { studyDay, studyDayStart, studyDayEnd } = await cards();
  const now = new Date(2026, 10, 1, 3, 30);
  assert.equal(studyDay(now), "2026-10-31");
  assert.equal(studyDayStart(now), new Date(2026, 9, 31, 4, 0).getTime());
  assert.ok(studyDayStart(now) <= now.getTime(), "the day has started by now");
  assert.equal(studyDayEnd(now), new Date(2026, 10, 1, 4, 0).getTime());
  assert.equal(studyDay(new Date(2026, 10, 1, 4, 0)), "2026-11-01");
  assert.equal(studyDayStart(new Date(2026, 10, 1, 4, 30)), new Date(2026, 10, 1, 4, 0).getTime());
});

test("Europe/Paris (29 Mar and 25 Oct 2026)", async () => {
  const { studyDayStart, studyDayEnd } = await cards();
  inZone("Europe/Paris", () => {
    for (const [m, d] of [[2, 29], [9, 25]]) {
      const before = new Date(2026, m, d, 3, 30);
      const after = new Date(2026, m, d, 4, 30);
      assert.equal(studyDayStart(after), new Date(2026, m, d, 4, 0).getTime());
      assert.ok(studyDayStart(before) <= before.getTime());
      assert.equal(studyDayStart(before), new Date(2026, m, d - 1, 4, 0).getTime());
      assert.equal(studyDayEnd(before), new Date(2026, m, d, 4, 0).getTime());
    }
  });
});
