"""Real-model check: translate the six reference sentences with their article context.

Run:  .venv/bin/python check_translation.py
Reads (read-only) the saved Le Monde article from the Readr library and loads Hy-MT2
(model from READR_TRANSLATOR_MODEL). Not part of the pytest suite.
"""

import json
import time
from pathlib import Path

from hymt import HyMt

ARTICLE = Path.home() / "Library/Application Support/Readr/library/articles/c259409c11b23b2e.json"

# (French fragment, meaning the translation must carry)
ROWS = [
    ("vice-président de l'exécutif dominé par l'extrême droite", "Deputy Prime Minister in Meloni's far-right-led government"),
    ("Les Russes ne nous livreront pas une guerre traditionnelle", "will not wage a conventional war on us"),
    ("A défaut de revendications", "absent any claim of responsibility"),
    ("actes de piratage", "hacking (not piracy)"),
    ("épisodes de dégradation", "acts of vandalism"),
    ("la vie chère", "the high cost of living"),
]


def norm(s: str) -> str:
    return s.replace("’", "'").replace("\xa0", " ").lower()


def main() -> None:
    article = json.loads(ARTICLE.read_text(encoding="utf-8"))
    sentences = [s for b in article["blocks"] for s in b.get("sentences", [])]
    engine = HyMt()
    print("MODEL", engine.model_id)
    for fragment, expected in ROWS:
        idx = next((i for i, s in enumerate(sentences) if norm(fragment) in norm(s)), None)
        if idx is None:
            print(f"NOT FOUND: {fragment}\n")
            continue
        context = sentences[max(0, idx - 3):idx]
        t0 = time.time()
        out = engine.translate([(sentences[idx], context)], "fr", "en")[0]
        secs = time.time() - t0
        print(f"FR : {sentences[idx]}\nEXPECT: {expected}\nEN : {out}\n({secs:.2f}s)\n")

    import mlx.core as mx

    print(f"peak memory: {mx.get_peak_memory() / 1e9:.2f} GB")


if __name__ == "__main__":
    main()
