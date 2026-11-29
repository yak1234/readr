import platform

import runtime

MARK = ".readr-ready"


def models(root, *codes):
    for code in codes:
        (root / code).mkdir(parents=True)
        (root / code / MARK).touch()
    return root


def test_model_dir_prefers_bundled_then_user(tmp_path):
    bundled = models(tmp_path / "bundled", "fr")
    user = models(tmp_path / "user", "de")
    assert runtime.stanza_dir("fr", user, MARK, bundled) == bundled
    assert runtime.stanza_dir("de", user, MARK, bundled) == user
    assert runtime.stanza_dir("it", user, MARK, bundled) == user  # not there yet: it downloads to the user's


def test_half_shipped_models_do_not_count(tmp_path):
    bundled = tmp_path / "bundled"
    (bundled / "fr").mkdir(parents=True)  # no marker
    assert runtime.stanza_dir("fr", tmp_path / "user", MARK, bundled) == tmp_path / "user"


def test_model_dir_in_development_is_the_users(tmp_path, monkeypatch):
    monkeypatch.delenv("READR_BUNDLED_STANZA", raising=False)
    assert runtime.stanza_dir("fr", tmp_path, MARK) == tmp_path


def test_seed_copies_only_missing_dictionaries(tmp_path):
    seed, data = tmp_path / "seed", tmp_path / "data"
    seed.mkdir()
    data.mkdir()
    (seed / "fr-en.sqlite").write_bytes(b"shipped fr")
    (seed / "ar-en.sqlite").write_bytes(b"shipped ar")
    (data / "fr-en.sqlite").write_bytes(b"rebuilt here")
    assert runtime.seed_dictionaries(data, seed) == ["ar-en.sqlite"]
    assert (data / "fr-en.sqlite").read_bytes() == b"rebuilt here"
    assert (data / "ar-en.sqlite").read_bytes() == b"shipped ar"
    assert runtime.seed_dictionaries(data, seed) == []
    assert not list(data.glob("*.part"))


def test_seed_without_a_seed_dir_just_makes_the_folder(tmp_path, monkeypatch):
    monkeypatch.delenv("READR_DICTIONARY_SEED", raising=False)
    assert runtime.seed_dictionaries(tmp_path / "new" / "data") == []
    assert (tmp_path / "new" / "data").is_dir()


def test_speech_runner_mac_arm64_uses_metal(tmp_path, monkeypatch):
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin" / "nemo-speech").touch()
    monkeypatch.setenv("READR_SPEECH_RUNNER", str(tmp_path))
    assert runtime.speech_runner("Darwin", "arm64") == (tmp_path / "bin" / "nemo-speech", "metal")


def test_speech_runner_unknown_platform_is_none(tmp_path, monkeypatch):
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin" / "nemo-speech").touch()
    monkeypatch.setenv("READR_SPEECH_RUNNER", str(tmp_path))
    assert runtime.speech_runner("Windows", "AMD64") is None
    assert runtime.speech_runner("Darwin", "x86_64") is None


def test_translator_message_off_apple_silicon(monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Windows")
    monkeypatch.setattr(platform, "machine", lambda: "AMD64")
    assert runtime.translator_available() == "Translation isn't available on this computer yet (it needs an Apple Silicon Mac)."
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    monkeypatch.setattr(platform, "machine", lambda: "arm64")
    assert runtime.translator_available() is None


def test_languages_path_exists():
    assert runtime.languages_path().is_file()


def test_speech_models_by_name_in_development_by_path_when_shipped(tmp_path, monkeypatch):
    monkeypatch.delenv("READR_SPEECH_MODELS", raising=False)
    assert runtime.speech_model_args() == ["--tts-model", "magpie", "--asr-model", "nemotron-3.5"]
    monkeypatch.setenv("READR_SPEECH_MODELS", str(tmp_path))
    assert runtime.speech_model_args() == [
        "--tts-model", str(tmp_path / "tts.gguf"),
        "--codec-model", str(tmp_path / "codec.gguf"),
        "--tokenizer-dir", str(tmp_path / "tokenizer"),
        "--asr-model", str(tmp_path / "asr.gguf"),
    ]  # fmt: skip


def test_a_dictionary_that_cannot_be_copied_is_skipped_and_leaves_nothing_behind(tmp_path, monkeypatch):
    # A full disk on first launch must not stop the helper: the dictionary is downloaded later instead.
    seed, data = tmp_path / "seed", tmp_path / "data"
    seed.mkdir()
    (seed / "ar-en.sqlite").write_bytes(b"shipped ar")
    (seed / "fr-en.sqlite").write_bytes(b"shipped fr")
    real = runtime.shutil.copyfile

    def copy(source, target):
        if "ar-en" in str(source):
            open(target, "wb").write(b"half")
            raise OSError(28, "No space left on device")
        return real(source, target)

    monkeypatch.setattr(runtime.shutil, "copyfile", copy)
    assert runtime.seed_dictionaries(data, seed) == ["fr-en.sqlite"]
    assert sorted(p.name for p in data.iterdir()) == ["fr-en.sqlite"]


def test_a_data_folder_that_cannot_be_made_is_not_fatal(tmp_path):
    blocker = tmp_path / "file"
    blocker.write_text("not a folder")
    assert runtime.seed_dictionaries(blocker / "data", tmp_path) == []
