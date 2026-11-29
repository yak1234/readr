import { test } from "node:test";
import assert from "node:assert/strict";
import { LEARN_AHEAD_MS, cardKey, commit, fail, rate, reveal, startReview, type ReviewSession, type SessionCard } from "../src/lib/review-session";

const NOW = new Date(2026, 10, 9, 10).getTime();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const card = (id: string, due = NOW) => ({ id, due });
/** Rates the current card and commits the scheduler's answer, as a review that saved does. */
const rated = <C extends SessionCard>(s: ReviewSession<C>, r: 1 | 2 | 3 | 4, updated: C | null) => {
  const p = rate(s, r);
  return p.pending ? commit(p, p.pending.key, updated, NOW) : p;
};

test("a review starts on the first card, hidden, with every card remaining", () => {
  const s = startReview([card("a"), card("b"), card("c")]);
  assert.equal(s.current?.id, "a");
  assert.equal(s.revealed, false);
  assert.equal(s.remaining, 3);
  assert.equal(s.reviewed, 0);
});

test("an empty review has no current card and nothing remaining", () => {
  const s = startReview([]);
  assert.equal(s.current, null);
  assert.equal(s.remaining, 0);
  assert.equal(reveal(s), s);
  assert.equal(rate(s, 3), s);
});

test("reveal shows the back of the current card and changes nothing else", () => {
  const s = startReview([card("a"), card("b")]);
  const r = reveal(s);
  assert.equal(r.revealed, true);
  assert.equal(r.current?.id, "a");
  assert.equal(r.remaining, 2);
  assert.equal(reveal(r), r, "revealing twice is a no-op");
  assert.equal(s.revealed, false, "the old state is untouched");
});

test("rating before the card is revealed does nothing", () => {
  const s = startReview([card("a")]);
  assert.equal(rate(s, 3), s);
});

test("rating moves to the next card, hidden, and counts the review", () => {
  const s = rated(reveal(startReview([card("a"), card("b")])), 3, card("a", NOW + 4 * DAY));
  assert.equal(s.current?.id, "b");
  assert.equal(s.revealed, false);
  assert.equal(s.remaining, 1);
  assert.equal(s.reviewed, 1);
});

test("rating the last card finishes the review", () => {
  const s = rated(reveal(startReview([card("a")])), 4, card("a", NOW + 9 * DAY));
  assert.equal(s.current, null);
  assert.equal(s.remaining, 0);
  assert.equal(s.reviewed, 1);
});

test("an Again card due within the session comes back at the end, with its new due time", () => {
  let s = startReview([card("a"), card("b"), card("c")]);
  s = rated(reveal(s), 1, card("a", NOW + MIN));
  assert.deepEqual(s.queue.map((c) => c.id), ["b", "c", "a"]);
  assert.equal(s.remaining, 3);
  assert.equal(s.queue.at(-1)?.due, NOW + MIN, "the re-queued card is the updated one");
});

test("several Again cards come back in the order they were failed", () => {
  let s = startReview([card("a"), card("b"), card("c")]);
  s = rated(reveal(s), 1, card("a", NOW + MIN));
  s = rated(reveal(s), 3, card("b", NOW + 3 * DAY));
  s = rated(reveal(s), 1, card("c", NOW + 5 * MIN));
  assert.deepEqual(s.queue.map((c) => c.id), ["a", "c"]);
  s = rated(reveal(s), 1, card("a", NOW + 2 * MIN));
  assert.deepEqual(s.queue.map((c) => c.id), ["c", "a"], "failed again: back to the end once more");
  s = rated(reveal(s), 3, card("c", NOW + DAY));
  s = rated(reveal(s), 3, card("a", NOW + DAY));
  assert.equal(s.current, null);
  assert.equal(s.reviewed, 6, "every rating counts, re-queued ones too");
});

test("only Again re-queues: Hard on a learning card due soon leaves the session", () => {
  const s = rated(reveal(startReview([card("a"), card("b")])), 2, card("a", NOW + 6 * MIN));
  assert.deepEqual(s.queue.map((c) => c.id), ["b"]);
});

test("an Again card due beyond the session's horizon is not re-queued", () => {
  const s = rated(reveal(startReview([card("a"), card("b")])), 1, card("a", NOW + LEARN_AHEAD_MS + 1));
  assert.deepEqual(s.queue.map((c) => c.id), ["b"]);
  const edge = rated(reveal(startReview([card("a"), card("b")])), 1, card("a", NOW + LEARN_AHEAD_MS));
  assert.deepEqual(edge.queue.map((c) => c.id), ["b", "a"], "exactly at the horizon still counts");
});

test("a card that was deleted meanwhile (null from the review) leaves the session", () => {
  const s = rated(reveal(startReview([card("a"), card("b")])), 1, null);
  assert.deepEqual(s.queue.map((c) => c.id), ["b"]);
  assert.equal(s.reviewed, 0, "nothing was reviewed");
});

test("startReview drops duplicate cards", () => {
  assert.deepEqual(startReview([card("a"), card("a"), card("b")]).queue.map((c) => c.id), ["a", "b"]);
});

test("a rating is pending until the scheduler answers; more ratings meanwhile are ignored", () => {
  const shown = reveal(startReview([card("a"), card("b")]));
  const p = rate(shown, 3);
  assert.deepEqual(p.pending, { key: cardKey(card("a")), rating: 3 });
  assert.equal(p.current?.id, "a", "the card stays until the rating is saved");
  assert.equal(rate(p, 3), p, "a second press while saving does nothing");
  assert.equal(rate(p, 1), p);
  const done = commit(p, p.pending!.key, card("a", NOW + 4 * DAY), NOW);
  assert.equal(done.pending, null);
  assert.equal(done.current?.id, "b");
  assert.equal(done.reviewed, 1);
});

test("an answer for another card (a stale key) changes nothing", () => {
  const p = rate(reveal(startReview([card("a"), card("b")])), 3);
  assert.equal(commit(p, cardKey(card("b")), card("b", NOW + DAY), NOW), p);
  assert.equal(commit(reveal(startReview([card("a")])), cardKey(card("a")), card("a", NOW + DAY), NOW).current?.id, "a", "nothing pending: nothing to commit");
});

test("the key tells a re-queued Again card from its earlier showing", () => {
  let s = startReview([card("a")]);
  const first = rate(reveal(s), 1);
  const firstKey = first.pending!.key;
  s = commit(first, firstKey, card("a", NOW + MIN), NOW);
  assert.equal(s.current?.id, "a", "back again");
  const second = rate(reveal(s), 3);
  assert.notEqual(second.pending!.key, firstKey);
  assert.equal(commit(second, firstKey, card("a", NOW + 2 * MIN), NOW), second, "a late answer to the first rating is ignored");
  assert.equal(commit(second, second.pending!.key, card("a", NOW + DAY), NOW).current, null);
});

test("a rating that couldn't be saved leaves the card showing, says so, and can be tried again", () => {
  const p = rate(reveal(startReview([card("a"), card("b")])), 3);
  const f = fail(p, p.pending!.key);
  assert.equal(f.pending, null);
  assert.equal(f.failed, true);
  assert.equal(f.current?.id, "a");
  assert.equal(f.revealed, true);
  assert.equal(f.reviewed, 0);
  const retry = rate(f, 3);
  assert.equal(retry.failed, false, "trying again clears the notice");
  assert.ok(retry.pending);
  assert.equal(fail(retry, cardKey(card("b"))), retry, "a stale failure changes nothing");
});
