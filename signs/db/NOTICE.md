# Attribution / NOTICE

This directory contains metadata, class lists, licenses, and a pretrained model
derived from the following open datasets. The video data itself is **not**
redistributed here.

## Bukva

- Title: Bukva: Russian Sign Language Alphabet
- Authors: Kvanchiani, Surovtsev, Nagaev, Petrova, Kapitanov
- Repository: https://github.com/ai-forever/bukva
- Paper: https://aclanthology.org/2026.wslp-1.15/
- License: CC BY-SA 4.0 (variant) — see `licenses/bukva-license.pdf`
- Model: `models/bukva-mobilenetv2-tsm.onnx`, MobileNetV2_TSM, top-1 83.6%
- Dataset: 3,757 videos, 33 RSL dactyl letters, 155 signers, ~4 h, ~27 GB

## Slovo

- Title: Slovo: Russian Sign Language Dataset
- Authors: Kapitanov, Kvanchiani, Nagaev, Petrova
- Repository: https://github.com/hukenovs/slovo
- Paper: https://arxiv.org/abs/2305.14527
- License: CC BY-SA 4.0 (variant) — see `licenses/slovo-license.pdf`
- Dataset: 20,400 videos, 1,000 classes (33 dactyl letters + 967 isolated signs),
  194 signers, ~9.2 h, ~16 GB; 1.2 GB MediaPipe landmarks.

## Changes

Class lists were extracted from the public `constants.py` files and normalized to
JSON. The Bukva ONNX model was downloaded from the official download URL and its
SHA-256 is recorded in `sources.json`. No dataset videos are included.
