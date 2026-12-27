# Plate reader service

Python service behind the app's `PlateReader` interface (ADR-007, ADR-018). It is optional: when it is down the guard
screen says so and the plate is typed.

Three open-source parts: the plate **detector** from `fast-alpr` (MIT), **Awiros-ANPR-OCR** (Apache-2.0 on its model
card; a PP-OCRv5 recogniser fine-tuned for Indian plates, run with the PaddleOCR code) and the `fast-plate-ocr`
global model (MIT) as a second opinion. Each plate is read from several crop widths and the answers are voted
(`engine.py`); `indian.py` checks the plate shape.

    python -m venv .local/reader-venv
    .local/reader-venv/Scripts/python -m pip install -r services/reader/requirements.txt   # Linux: bin/python
    npm run reader:models               # fetches the Awiros weights and PaddleOCR source at pinned versions (~150 MB)
    npm run reader                      # listens on 127.0.0.1:8090 (READER_PORT)
    npm run reader:test                 # plate-shape and server tests, no packages needed
    npm run reader:accuracy             # makes two sets of 300 synthetic images, writes docs/reader-accuracy.md

Without `npm run reader:models` the service still starts and uses the global model alone (set `READER_AWIROS=0` to
force that). The first start also downloads the two small fast-alpr model files (about 11 MB). The service stores
nothing and sees only re-encoded images. On any address other than 127.0.0.1 it needs `READER_SECRET` (32 or more
characters, the same value in the web app's settings) and does not start without it. How well it reads is in `docs/reader-accuracy.md`.
