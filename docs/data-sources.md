# Data sources and third-party components

Everything here was checked by running the install and reading the package metadata and licence files, on
**2026-12-22**. A line marked **Verify** is something that could not be settled from a source and is still open.

## Plate reading engine (Stage 4, ADR-018)

| Component | Version | Licence | Source | Notes |
|-----------|---------|---------|--------|-------|
| fast-alpr | 0.4.0 | MIT | PyPI metadata and `LICENSE` in the wheel | Wraps the two below |
| open-image-models (plate detector, YOLO-v9 ONNX) | 0.6.0 | MIT | same | Model `yolo-v9-t-384-license-plate-end2end`, 7.4 MB, downloaded on first start |
| fast-plate-ocr (global text reader, ONNX) | 1.1.0 | MIT | same | Model `cct-s-v2-global-model`; its config lists 65 plate regions and India is not one of them. Used as a second opinion |
| **Awiros-ANPR-OCR** (Indian plate recogniser, PP-OCRv5 fine-tuned) | revision `eadbc5a`, `model.safetensors` SHA-256 `f9f1264e...e47` | Apache-2.0 | `license: apache-2.0` on the Hugging Face model card (`Awiros/anpr-ocr`) and a `LICENSE` file in the repo, read 2026-12-22 | 150 MB, fetched by `npm run reader:models` into `.local`, not committed |
| PaddleOCR source (builds the model) | commit `5cf9233` | Apache-2.0 | `LICENSE` in the repository | Cloned into `.local` at a pinned commit |
| paddlepaddle (CPU) 3.3.1, safetensors, onnxruntime 1.32.0, numpy, Pillow, OpenCV, scikit-image | pinned in `services/reader/requirements.txt` | Apache-2.0 / MIT / BSD / HPND | PyPI | Dependencies |

**Verify:** the Awiros authors state Apache-2.0 for the released weights; the training data (558,767 samples, grown from
6,839 public ones by synthesis and pseudo-labelling) is not published, so its own licences cannot be checked. This does
not change the weights' declared licence but is worth knowing before any commercial use. The fast-alpr model weights
have no separate licence statement beyond the packages' MIT (**Verify**, unchanged).

**Tried and not used:** RapidOCR 1.4.4 (Apache-2.0), PaddleOCR models through ONNX: read fewer test plates than the
global model. The Awiros figure of 98.4% on its own held-out Indian plates is the authors' claim; our measurement is in
`docs/reader-accuracy.md`.

Sources: [fast-alpr on PyPI](https://pypi.org/project/fast-alpr/), [fast-plate-ocr](https://github.com/ankandrew/fast-plate-ocr),
[Awiros/anpr-ocr on Hugging Face](https://huggingface.co/Awiros/anpr-ocr), checked 2026-12-22.

## Synthetic plate images

Made by `tools/plates/generate.py`. Plate text is random and in Indian format; no real registration is used on
purpose, and a match with a real one would be chance. Font: DejaVu Sans Bold (Bitstream Vera licence, free to use),
read from the matplotlib package at run time and not copied into the repository. The 12 demo images in
`apps/web/public/demo-plates/` are generated output. No external image dataset is used.
