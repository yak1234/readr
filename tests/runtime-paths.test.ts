import { test } from "node:test";
import assert from "node:assert/strict";
import { pythonEnv, runtimePaths, type Where } from "../electron/runtime-paths";

const R = "/Applications/Readr.app/Contents/Resources";
const UD = "/Users/ada/Library/Application Support/Readr";
const LOGS = "/Users/ada/Library/Logs/Readr";

function where(over: Partial<Where> & { files?: string[] } = {}): Where {
  const files = new Set(over.files ?? []);
  return {
    packaged: true,
    appPath: `${R}/app.asar`,
    resourcesPath: R,
    userData: UD,
    logs: LOGS,
    home: "/Users/ada",
    platform: "darwin",
    arch: "arm64",
    env: {},
    exists: (p) => files.has(p),
    ...over,
  };
}

test("packaged mac: everything comes from Resources/runtime", () => {
  const p = runtimePaths(where());
  const python = `${R}/runtime/python/bin/python3`;
  assert.deepEqual(
    { ...p, ffmpeg: undefined, llamaServer: undefined },
    {
      sidecarDir: `${R}/sidecar`,
      python,
      ttsPython: python,
      translatorModel: `${R}/runtime/models/hy-mt2`,
      speechModelDir: `${R}/runtime/models/speech`,
      bundledStanza: `${R}/runtime/models/stanza`,
      userStanza: `${UD}/models/stanza`,
      dictionarySeed: `${R}/runtime/dictionaries`,
      dictionaries: `${UD}/dictionaries`,
      ytDlp: { command: python, args: ["-m", "yt_dlp"] },
      helperLog: `${LOGS}/helpers.log`,
      pycache: `${UD}/pycache`,
      hfHome: `${UD}/hf`,
      ffmpeg: undefined,
      llamaServer: undefined,
    },
  );
});

test("packaged windows: python.exe at the runtime root", () => {
  const res = "C:\\Program Files\\Readr\\resources";
  const p = runtimePaths(where({ platform: "win32", arch: "x64", resourcesPath: res, appPath: `${res}\\app.asar`, userData: "C:\\Users\\ada\\AppData\\Roaming\\Readr", logs: "C:\\Users\\ada\\AppData\\Roaming\\Readr\\logs", home: "C:\\Users\\ada" }));
  assert.equal(p.python, `${res}\\runtime\\python\\python.exe`);
  assert.equal(p.ttsPython, p.python);
  assert.equal(p.sidecarDir, `${res}\\sidecar`);
  assert.equal(p.translatorModel, `${res}\\runtime\\models\\hy-mt2`);
  assert.equal(p.dictionaries, "C:\\Users\\ada\\AppData\\Roaming\\Readr\\dictionaries");
  assert.deepEqual(p.ytDlp, { command: p.python, args: ["-m", "yt_dlp"] });
});

const REPO = "/Users/ada/readr";
const dev = (over: Partial<Where> & { files?: string[] } = {}) => where({ packaged: false, appPath: REPO, resourcesPath: "/x/Electron.app/Contents/Resources", ...over });

test("development: the repo's virtualenvs and folders, as before", () => {
  const p = runtimePaths(dev({ files: [`${REPO}/sidecar/.venv/bin/python`, `${REPO}/sidecar/.venv-tts/bin/python`, "/usr/local/bin/yt-dlp"] }));
  assert.equal(p.sidecarDir, `${REPO}/sidecar`);
  assert.equal(p.python, `${REPO}/sidecar/.venv/bin/python`);
  assert.equal(p.ttsPython, `${REPO}/sidecar/.venv-tts/bin/python`);
  assert.equal(p.translatorModel, null);
  assert.equal(p.speechModelDir, null);
  assert.equal(p.bundledStanza, null);
  assert.equal(p.userStanza, `${REPO}/sidecar/models/stanza`);
  assert.equal(p.dictionarySeed, null);
  assert.equal(p.dictionaries, `${REPO}/sidecar/data`);
  assert.equal(p.pycache, null);
  assert.deepEqual(p.ytDlp, { command: "/usr/local/bin/yt-dlp", args: [] });
  // Nothing installed: the names, for PATH to resolve.
  const bare = runtimePaths(dev());
  assert.equal(bare.python, "python3");
  assert.deepEqual(bare.ytDlp, { command: "yt-dlp", args: [] });
  assert.equal(runtimePaths(dev({ platform: "win32" })).python, "python");
});

test("development without .venv-tts: read-aloud is not set up", () => {
  assert.equal(runtimePaths(dev({ files: [`${REPO}/sidecar/.venv/bin/python`] })).ttsPython, null);
});

const OVERRIDES = {
  READR_SIDECAR_DIR: "/t/sidecar",
  READR_PYTHON: "/t/python",
  READR_TTS_PYTHON: "/t/tts-python",
  READR_YTDLP: "/t/yt-dlp",
  STANZA_RESOURCES_DIR: "/t/stanza",
  READR_DATA_DIR: "/t/data",
  READR_TRANSLATOR_MODEL: "/t/model",
  READR_FFMPEG: "/t/ffmpeg",
  READR_SPEECH_MODELS: "/t/speech",
  READR_LLAMA_SERVER: "/t/llama",
  HF_HOME: "/t/hf",
};

test("development: overrides from the environment win", () => {
  const p = runtimePaths(dev({ env: OVERRIDES, files: ["/t/llama"] }));
  assert.equal(p.sidecarDir, "/t/sidecar");
  assert.equal(p.python, "/t/python");
  assert.equal(p.ttsPython, "/t/tts-python");
  assert.deepEqual(p.ytDlp, { command: "/t/yt-dlp", args: [] });
  assert.equal(p.userStanza, "/t/stanza");
  assert.equal(p.dictionaries, "/t/data");
  assert.equal(p.translatorModel, "/t/model");
  assert.equal(p.ffmpeg, "/t/ffmpeg");
  assert.equal(p.llamaServer, "/t/llama");
});

test("packaged: the environment can't point Readr at other programs or folders", () => {
  // Whoever starts the app chooses its environment; the programs it runs get its permissions (Full Disk Access).
  assert.deepEqual(runtimePaths(where({ env: OVERRIDES, files: ["/t/llama", "/t/ffmpeg"] })), runtimePaths(where()));
});

test("packaged: Python uses only its own packages and keeps what it writes in the user's folders", () => {
  const p = runtimePaths(where());
  assert.equal(p.hfHome, `${UD}/hf`);
  assert.deepEqual(pythonEnv(p), { PYTHONPYCACHEPREFIX: `${UD}/pycache`, PYTHONNOUSERSITE: "1" });
  assert.deepEqual(pythonEnv(runtimePaths(dev())), {});
  assert.equal(runtimePaths(dev()).hfHome, null);
});

test("llama-server: optional, and an empty override turns it off", () => {
  assert.equal(runtimePaths(dev()).llamaServer, null);
  assert.equal(runtimePaths(dev({ files: ["/opt/homebrew/bin/llama-server"] })).llamaServer, "/opt/homebrew/bin/llama-server");
  assert.equal(runtimePaths(dev({ files: ["/opt/homebrew/bin/llama-server"], env: { READR_LLAMA_SERVER: "" } })).llamaServer, null);
  assert.equal(runtimePaths(dev({ env: { READR_LLAMA_SERVER: "/t/llama" }, files: ["/t/llama"] })).llamaServer, "/t/llama");
});

test("ffmpeg: the one that ships with the app; in development, Homebrew's or the PATH's", () => {
  const shipped = `${R}/runtime/ffmpeg/ffmpeg`;
  assert.equal(runtimePaths(where({ files: [shipped, "/opt/homebrew/bin/ffmpeg"] })).ffmpeg, shipped);
  assert.equal(runtimePaths(where({ platform: "win32", resourcesPath: "C:\\r", files: ["C:\\r\\runtime\\ffmpeg\\ffmpeg.exe"] })).ffmpeg, "C:\\r\\runtime\\ffmpeg\\ffmpeg.exe");
  assert.equal(runtimePaths(dev({ files: [shipped, "/usr/local/bin/ffmpeg"] })).ffmpeg, "/usr/local/bin/ffmpeg");
  assert.equal(runtimePaths(dev()).ffmpeg, "ffmpeg");
});
