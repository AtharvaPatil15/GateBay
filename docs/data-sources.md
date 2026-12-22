# Data sources and third-party components

Everything here was checked by running the install and reading the package metadata and licence files, on
**2026-12-22**. A line marked **Verify** is something that could not be settled from a source and is still open.

## Plate reading engine (Stage 4, ADR-018)

| Component | Version | Licence (code) | Source | Notes |
|-----------|---------|----------------|--------|-------|
| fast-alpr | 0.4.0 | MIT | PyPI package metadata and `LICENSE` file in the wheel | Wraps the two below |
| open-image-models (plate detector, YOLO-v9 ONNX) | 0.6.0 | MIT | same | Model `yolo-v9-t-384-license-plate-end2end`, 7.4 MB, downloaded on first start |
| fast-plate-ocr (text reader, ONNX) | 1.1.0 | MIT | same | Model `cct-s-v2-global-model`; the model's config lists 65 plate regions and **India is not one of them** |
| onnxruntime, numpy, Pillow, OpenCV (headless) | 1.32.0, 2.5.5, 13.0.0, 5.1.0 | MIT / BSD / HPND / Apache-2.0 | PyPI | Installed as dependencies |

**Verify:** the licence of the trained model weights (the `.onnx` files). The packages declare MIT for the code; no
separate statement for the weights was found on the project pages or in the packages. Until the owner or a
maintainer confirms it, the weights are downloaded by the user's machine at first start and are not committed to
this repository or redistributed.

**Verify:** Indian-plate support. None of the published models names India. The accuracy report measures this on
synthetic Indian-format plates only. A different engine trained for India (for example Awiros-ANPR-OCR on Hugging
Face, found by search, licence not checked) was not evaluated.

Search sources used: [fast-alpr on PyPI](https://pypi.org/project/fast-alpr/),
[fast-plate-ocr](https://github.com/ankandrew/fast-plate-ocr), checked 2026-12-22.

## Synthetic plate images

Made by `tools/plates/generate.py`. Plate text is random and in Indian format; no real registration is used on
purpose, and a match with a real one would be chance. Font: DejaVu Sans Bold (Bitstream Vera licence, free to use),
read from the matplotlib package at run time and not copied into the repository. The 12 demo images in
`apps/web/public/demo-plates/` are generated output. No external image dataset is used.
