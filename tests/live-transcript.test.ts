import { test } from "node:test";
import assert from "node:assert/strict";
import { floatToPcm16, level } from "../shared/pcm-tap";
import { LiveSegments, Segmenter, appendCues, finalToCues, liveCaption, liveSentenceIdAt, previewParagraph, recogniserMessage, segmentQueue, trimLive } from "../shared/live-transcript";
import { LIVE_CHANNELS, radioArticle } from "../shared/live";
import { cueAt, wordsToCues } from "../shared/captions";

test("float audio becomes clamped 16-bit PCM", () => {
  const pcm = floatToPcm16(new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2]));
  assert.deepEqual([...pcm], [0, 16383, -16384, 32767, -32768, 32767, -32768]);
});

test("level is the RMS of 16-bit audio on a 0..1 scale", () => {
  assert.equal(level(new Int16Array([0, 0, 0, 0])), 0);
  assert.ok(Math.abs(level(new Int16Array([16384, -16384])) - 0.5) < 0.001);
});

const CHUNK = 4096; // samples at 16 kHz = 0.256 s
const step = CHUNK / 16000;

test("segments are committed at a quiet moment after the minimum length", () => {
  const s = new Segmenter({ minSeconds: 1, maxSeconds: 10, quiet: 0.02 });
  const commits: number[] = [];
  for (let i = 0; i < 12; i++) {
    const loud = i !== 6; // a pause at 1.5 s
    if (s.push(CHUNK, loud ? 0.3 : 0.001, i * step)) commits.push(i);
  }
  assert.deepEqual(commits, [6]);
  assert.equal(s.start, 6 * step);
});

test("a segment is forced closed at the maximum length", () => {
  const s = new Segmenter({ minSeconds: 1, maxSeconds: 2, quiet: 0.02 });
  const commits: number[] = [];
  for (let i = 0; i < 20; i++) if (s.push(CHUNK, 0.3, i * step)) commits.push(i);
  assert.deepEqual(commits, [8, 16]);
});

test("a jump in the media time (ad, seek, pause) starts a new segment", () => {
  const s = new Segmenter({ minSeconds: 5, maxSeconds: 10, quiet: 0.02 });
  assert.equal(s.push(CHUNK, 0.3, 100), false);
  assert.equal(s.push(CHUNK, 0.3, 100 + step), false);
  assert.equal(s.push(CHUNK, 0.3, 160), true);
  assert.equal(s.start, 160);
});

test("final words become timed sentences in media time", () => {
  const cues = finalToCues(
    [
      { word: "Bonjour", start: 0.1, end: 0.5 },
      { word: "à", start: 0.6, end: 0.7 },
      { word: "tous.", start: 0.8, end: 1.2 },
      { word: "Voici", start: 2.0, end: 2.3 },
      { word: "les", start: 2.4, end: 2.5 },
      { word: "titres.", start: 2.6, end: 3.0 },
    ],
    100,
    "fr",
  );
  assert.deepEqual(
    cues.map((c) => [c.text, c.start]),
    [
      ["Bonjour à tous.", 100.1],
      ["Voici les titres.", 102],
    ],
  );
});

test("each commit is matched to its segment's start, even when it was silent", () => {
  const q = segmentQueue();
  q.committing(10, { startSample: 0, endSample: 160000 });
  q.committing(20);
  assert.deepEqual(q.committed(), { start: 10, samples: { startSample: 0, endSample: 160000 }, final: null }); // silent: no transcript arrived
  const f = { text: "Deuxième.", words: [{ word: "Deuxième.", start: 0.5, end: 1 }] };
  q.final(f);
  assert.deepEqual(q.committed(), { start: 20, samples: null, final: f });
  assert.equal(q.committed(), null);
});

test("each committed segment knows its samples, across forced commits", () => {
  // Segments of at most 1 s (4 chunks of 4096 samples ≈ 1.02 s); the first sample is number 1000.
  const seg = new LiveSegments(1000, { minSeconds: 0.5, maxSeconds: 1, quiet: 0.02 });
  let at = 1000;
  const commits: boolean[] = [];
  for (let i = 0; i < 10; i++) {
    commits.push(seg.push(CHUNK, 0.5, i * step, at));
    at += CHUNK;
  }
  assert.deepEqual(commits.map((c, i) => (c ? i : -1)).filter((i) => i >= 0), [4, 8]);
  // The recogniser acknowledges both commits; a quiet chunk (pause) then cuts a third, shorter one.
  assert.equal(seg.push(CHUNK, 0.001, 10 * step, at), true);
  const spans = [seg.committed(), seg.committed(), seg.committed()].map((c) => c?.samples);
  assert.deepEqual(spans, [
    { startSample: 1000, endSample: 1000 + 4 * CHUNK },
    { startSample: 1000 + 4 * CHUNK, endSample: 1000 + 8 * CHUNK },
    { startSample: 1000 + 8 * CHUNK, endSample: 1000 + 10 * CHUNK },
  ]);
  assert.equal(seg.committed(), null);
});

test("a segment's media start and transcript stay paired with its samples", () => {
  const seg = new LiveSegments(0, { minSeconds: 0.5, maxSeconds: 1, quiet: 0.02 });
  for (let i = 0; i < 5; i++) seg.push(CHUNK, 0.5, 30 + i * step, i * CHUNK);
  const f = { text: "Un.", words: [{ word: "Un.", start: 0, end: 0.4 }] };
  seg.final(f);
  assert.deepEqual(seg.committed(), { start: 30, samples: { startSample: 0, endSample: 4 * CHUNK }, final: f });
});

test("finished sentences are appended to a live article as a paragraph, with their times", () => {
  const station = LIVE_CHANNELS.find((c) => c.kind === "radio")!;
  let a = radioArticle(station);
  a = appendCues(a, [
    { text: "Bonjour.", start: 1, end: 2 },
    { text: "Il est midi.", start: 2, end: 3.5 },
  ]);
  a = appendCues(a, [{ text: "Les titres.", start: 10, end: 11 }]);
  assert.deepEqual(a.blocks.map((b) => b.sentences), [["Bonjour.", "Il est midi."], ["Les titres."]]);
  assert.deepEqual(a.cues, [[[1, 2], [2, 3.5]], [[10, 11]]]);
  assert.equal(appendCues(a, []), a);
});

test("live sentence ids follow their sentences, and through the window", () => {
  let a = radioArticle(LIVE_CHANNELS.find((c) => c.kind === "radio")!);
  a = appendCues(a, [{ text: "Sans id.", start: 0, end: 1 }]);
  assert.equal(a.liveIds, undefined, "no ids, no field");
  a = appendCues(a, [
    { text: "Bonjour.", start: 1, end: 2, id: "s1" },
    { text: "Il est midi.", start: 2, end: 3.5, id: "s2" },
  ]);
  a = appendCues(a, [{ text: "Les titres.", start: 4000, end: 4001, id: "s3" }], { windowSeconds: 3600 });
  assert.deepEqual(a.blocks.map((b) => b.sentences), [["Les titres."]]);
  assert.deepEqual(a.liveIds, [["s3"]]);
  assert.equal(liveSentenceIdAt(a, "0:0"), "s3");
  assert.equal(liveSentenceIdAt(a, "tv-subtitle"), "s3", "the TV subtitle is the newest sentence");
  assert.equal(liveSentenceIdAt(a, "0:1"), undefined);
  assert.equal(liveSentenceIdAt(a, "live-preview"), undefined);

  let b = radioArticle(LIVE_CHANNELS.find((c) => c.kind === "radio")!);
  b = appendCues(b, [{ text: "Sans id.", start: 0, end: 1 }]);
  b = appendCues(b, [{ text: "Avec.", start: 1, end: 2, id: "x" }]);
  assert.deepEqual(b.liveIds, [[""], ["x"]]);
  assert.equal(liveSentenceIdAt(b, "0:0"), undefined, "an empty id is no id");
  assert.equal(liveSentenceIdAt(b, "1:0"), "x");
});

/** A radio transcript of `n` two-sentence paragraphs, one every 60 s from t = 0. */
function hours(n: number, opts: Parameters<typeof appendCues>[2]) {
  let a = radioArticle(LIVE_CHANNELS.find((c) => c.kind === "radio")!);
  for (let i = 0; i < n; i++) {
    const t = i * 60;
    a = appendCues(a, [{ text: `Phrase ${i}.`, start: t, end: t + 3 }, { text: `Suite ${i}.`, start: t + 3, end: t + 6 }], opts);
  }
  return a;
}

test("a 60-minute window keeps only the last hour of a two-hour transcript", () => {
  const a = hours(120, { windowSeconds: 3600 });
  assert.equal(a.blocks.length, a.cues!.length);
  assert.equal(a.blocks[a.blocks.length - 1].sentences[0], "Phrase 119.");
  // Newest cue ends at 119 * 60 + 6 s; a paragraph stays if it ended within an hour of that.
  const newest = 119 * 60 + 6;
  for (const paragraph of a.cues!) assert.ok(newest - paragraph[paragraph.length - 1][1] <= 3600);
  // Only paragraphs that ended *more* than an hour before are dropped: 59 ended exactly one hour before.
  assert.equal(a.blocks[0].sentences[0], "Phrase 59.");
  assert.equal(a.blocks.length, 61);
});

test("an old paragraph with a kept (vocabulary) sentence survives the window", () => {
  const a = hours(120, { windowSeconds: 900, keep: (s) => s === "Suite 3." });
  const firsts = a.blocks.map((b) => b.sentences[0]);
  assert.ok(firsts.includes("Phrase 3."), "the saved sentence's paragraph is kept");
  assert.ok(!firsts.includes("Phrase 4."), "its neighbours are not");
  assert.equal(a.blocks.length, a.cues!.length);
  assert.equal(firsts[firsts.length - 1], "Phrase 119.");
});

test("window 0 keeps everything", () => {
  const a = hours(120, { windowSeconds: 0 });
  assert.equal(a.blocks.length, 120);
  assert.equal(a.cues!.length, 120);
});

test("shrinking the window later trims what is already there", () => {
  const a = hours(120, { windowSeconds: 0 });
  const trimmed = trimLive(a, { windowSeconds: 900 });
  assert.ok(trimmed.blocks.length > 10 && trimmed.blocks.length < 20);
  assert.equal(trimLive(a, { windowSeconds: 0 }), a);
});

test("live subtitles show the end of what is being said, cut at a word", () => {
  assert.equal(liveCaption("Bonjour à tous", 40), "Bonjour à tous");
  assert.equal(liveCaption("Le gouvernement a annoncé mardi une série de mesures pour les agriculteurs", 40), "…série de mesures pour les agriculteurs");
  assert.equal(liveCaption("", 40), "");
});

test("timed words group into timed sentences", () => {
  const cues = wordsToCues([
    { text: "600000", start: 2.88 }, { text: " selon", start: 3.92 }, { text: " la", start: 4.2 }, { text: " police.", start: 4.36 },
    { text: " Ce", start: 4.92 }, { text: " jeudi,", start: 5.2 }, { text: " des", start: 5.4 }, { text: " milliers", start: 5.9 }, { text: " ont", start: 6.1 }, { text: " défilé.", start: 6.6 },
  ]);
  assert.deepEqual(cues.map((c) => c.text), ["600000 selon la police.", "Ce jeudi, des milliers ont défilé."]);
  assert.equal(cues[0].start, 2.88);
  assert.equal(cues[0].end, 4.92); // the next sentence's first word
  assert.ok(Math.abs(cues[1].end - (6.6 + 0.6)) < 1e-9); // last word plus a short tail
});

test("words with trailing or doubled spaces don't lose sentences", () => {
  const cues = wordsToCues([
    { text: "Bonjour ", start: 0 },
    { text: " à tous.", start: 0.5 },
    { text: " Merci.", start: 1.2 },
  ]);
  assert.deepEqual(cues.map((c) => c.text), ["Bonjour à tous.", "Merci."]);
  assert.equal(cues[1].start, 1.2);
});

test("splits run-on sentences at a comma", () => {
  const words = Array.from({ length: 40 }, (_, i) => ({ text: `${i ? " " : ""}mot${i}${i === 20 ? "," : ""}`, start: i * 0.3 }));
  const cues = wordsToCues(words);
  assert.equal(cues.length, 2);
  assert.ok(cues[0].text.endsWith("mot20,"));
});

test("finds the cue at a time", () => {
  const cues = [{ text: "a", start: 1, end: 2 }, { text: "b", start: 2, end: 3 }];
  assert.equal(cueAt(cues, 0.5), -1);
  assert.equal(cueAt(cues, 1.5), 0);
  assert.equal(cueAt(cues, 2), 1);
  assert.equal(cueAt(cues, 9), 1);
});

test("the preview paragraph is the words being heard, never a repeat of the last final sentence", () => {
  assert.equal(previewParagraph("", "Bonjour."), "");
  assert.equal(previewParagraph("   ", ""), "");
  assert.equal(previewParagraph("  la suite  ", "Bonjour."), "la suite");
  assert.equal(previewParagraph("Bonjour.", "Bonjour."), "");
  assert.equal(previewParagraph(" Bonjour. ", "Bonjour."), "");
  assert.equal(previewParagraph("Bonjour  à tous", "Bonjour à tous"), "");
  assert.equal(previewParagraph("Bonjour", undefined), "Bonjour");
});

import { cleanFinal } from "../shared/live-transcript";

const w = (word: string, i = 0) => ({ word, start: i, end: i + 0.5 });

test("<unk> tokens are stripped from the words", () => {
  const f = cleanFinal({ text: "a <unk>b c d", words: [w("a"), w("<unk>b", 1), w("c", 2), w("d", 3)] });
  assert.deepEqual(f?.words.map((x) => x.word), ["a", "b", "c", "d"]);
  assert.equal(f?.text, "a b c d");
});

test("a segment that is mostly <unk> or empty after stripping is dropped", () => {
  assert.equal(cleanFinal({ text: "", words: [] }), null);
  assert.equal(cleanFinal({ text: "<unk> <unk>", words: [w("<unk>"), w("<unk>", 1)] }), null);
  assert.equal(cleanFinal({ text: "x <unk> <unk>", words: [w("x"), w("<unk>", 1), w("<unk>", 2)] }), null);
});

test("a recogniser frame that isn't a JSON message is ignored, not thrown", () => {
  assert.deepEqual(recogniserMessage('{"type":"session.updated"}'), { type: "session.updated" });
  assert.deepEqual(recogniserMessage('{"type":"conversation.item.input_audio_transcription.delta","delta":"Bon"}'), { type: "conversation.item.input_audio_transcription.delta", delta: "Bon" });
  for (const junk of ["", "not json", '{"type":', "null", "42", '"text"', "[1,2]", '{"delta":"x"}', '{"type":7}'])
    assert.equal(recogniserMessage(junk), null, junk);
});
