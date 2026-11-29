# Third-party software and models in Readr

Readr's installer carries the programs and models below so that it works without anything else installed.
Each stays under its own licence. This file is in the app at `Readr.app/Contents/Resources/THIRD-PARTY.md`; the
licence texts and notices it names are in the app too, at the paths given (all under `Readr.app/Contents/Resources/`).

## Programs and libraries

| Name | Version | Licence | Source |
|---|---|---|---|
| Electron | 45.2.3 | MIT (bundles Chromium and Node.js under their own licences; see LICENSES.chromium.html inside the app) | https://github.com/electron/electron |
| CPython (python-build-standalone) | 3.12.13 | PSF License 2.0 | https://github.com/astral-sh/python-build-standalone |
| PyTorch | 2.15.0 | BSD-3-Clause | https://github.com/pytorch/pytorch |
| MLX, mlx-lm | 0.32.4, 0.32.2 | MIT | https://github.com/ml-explore/mlx |
| Stanza | 1.15.0 | Apache-2.0 (code) | https://github.com/stanfordnlp/stanza |
| udapi (comes with Stanza, which requires udtools) | 0.5.2 | GPL-3.0-or-later | https://github.com/udapi/udapi-python |
| udtools (comes with Stanza, which requires it) | 0.2.9 | GPL-2.0-or-later | https://github.com/UniversalDependencies/tools |
| FastAPI, Uvicorn, httpx | 0.162.2, 0.54.0, 0.28.1 | MIT, BSD-3-Clause, BSD-3-Clause | https://github.com/fastapi/fastapi |
| huggingface_hub, transformers | 2.4.0, 5.22.2 | Apache-2.0 | https://github.com/huggingface |
| pyradios (Radio Browser directory) | 2.1.1 | MIT | https://github.com/andreztz/pyradios |
| num2words | 0.5.14 | LGPL-2.1 | https://github.com/savoirfairelinux/num2words |
| yt-dlp | 2026.10.26 | Unlicense | https://github.com/yt-dlp/yt-dlp |
| FFmpeg (the build in the imageio-ffmpeg package) | 9.0 (imageio-ffmpeg 0.8.1) | GPL-2.0-or-later (built with `--enable-gpl`, no non-free parts). Readr runs it as a separate program. Licence texts: `runtime/ffmpeg/licences/`; where its source is: `runtime/ffmpeg/SOURCE.md`. The package: https://github.com/imageio/imageio-ffmpeg | https://ffmpeg.org/releases/ffmpeg-9.0.tar.xz |
| NeMo-Speech.cpp | 0.3.0 | Apache-2.0: `runtime/speech/share/licenses/nemo-speech/LICENSE`, with its own notices in `THIRD_PARTY_NOTICES.md` next to it | https://github.com/NVIDIA |

The bundled Python also carries the packages those libraries depend on. Every package in it, with its version and
licence, is listed in `THIRD-PARTY-PACKAGES.md` next to this file; each package's own licence file is under
`runtime/python/lib/python3.12/site-packages/`. The app also carries its npm dependencies:

- @mozilla/readability (Apache-2.0)
- electron-context-menu (MIT)
- fast-xml-parser (MIT)
- kysely (MIT)
- p-queue (MIT)
- p-wait-for (MIT)
- tldts (MIT)
- ts-fsrs (MIT)

## Models

| Model | Where it comes from | Licence |
|---|---|---|
| Hy-MT2 1.8B (8-bit MLX conversion) | mlx-community/Hy-MT2-1.8B-8bit, from Tencent-Hunyuan/Hy-MT2-1.8B | Apache-2.0 |
| Magpie TTS Multilingual 357M | nvidia/magpie_tts_multilingual_357m | NVIDIA Open Model License: https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license |
| NanoCodec 22 kHz | nvidia/nemo-nano-codec-22khz-1.89kbps-21.5fps | NVIDIA Open Model License |
| Nemotron 3.5 ASR streaming 0.6B | nvidia/nemotron-3.5-asr-streaming-0.6b | OpenMDW 1.1: https://openmdw.ai/license/1-1/ |
| Stanza models: ar, en, es, fr, ru, zh-hans | stanfordnlp/stanza-<language> | Each model carries the licence of the treebank it was trained on (Universal Dependencies); these differ by language and some are for non-commercial use only. See https://stanfordnlp.github.io/stanza/available_models.html |

The three speech models are in `runtime/models/speech/`, with NVIDIA's notice ("Licensed by NVIDIA Corporation under
the NVIDIA Open Model License") and which file is under which licence in `NOTICE.txt`, the NVIDIA Open Model License
Agreement in `NVIDIA-Open-Model-License.pdf` and the OpenMDW licence in `OpenMDW-1.1.txt`, all in that folder.

## Data

- Dictionaries (Arabic, Chinese, French, Russian, Spanish, each into English): built from Wiktionary, by Wiktionary's contributors, as extracted by Wiktextract and published at https://kaikki.org. Wiktionary's text is under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/), and the dictionaries are under the same licence. The attribution is in the app next to them, in `runtime/dictionaries/ATTRIBUTION.md`.
- Radio stations: the community directory at https://www.radio-browser.info (public domain data), looked up live.
