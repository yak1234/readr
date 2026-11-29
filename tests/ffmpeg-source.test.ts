import { test } from "node:test";
import assert from "node:assert/strict";
import { ffmpegArgs } from "../electron/ffmpeg-source";

test("ffmpeg decodes the stream to 16 kHz mono signed 16-bit PCM on stdout", () => {
  assert.deepEqual(ffmpegArgs("http://x/y.mp3"), ["-loglevel", "error", "-protocol_whitelist", "http,https,tcp,tls,crypto", "-i", "http://x/y.mp3", "-f", "s16le", "-ac", "1", "-ar", "16000", "-"]);
});
