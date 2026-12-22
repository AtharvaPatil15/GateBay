# Plate reader service

Python service around `fast-alpr` (detector `open-image-models`, OCR `fast-plate-ocr`), behind the app's `PlateReader`
interface (ADR-007). It is optional: when it is down the guard screen says so and the plate is typed.

    python -m venv .local/reader-venv
    .local/reader-venv/Scripts/python -m pip install -r services/reader/requirements.txt   # Linux: bin/python
    npm run reader                      # listens on 127.0.0.1:8090 (READER_PORT)
    npm run reader:test                 # Indian format correction tests
    npm run reader:accuracy             # makes 300 synthetic images, writes docs/reader-accuracy.md

The first start downloads the two small model files (about 11 MB) from the engines' GitHub releases. Nothing is
sent to the service except re-encoded images, and it stores nothing. See `docs/reader-accuracy.md` for how well it
reads (it does not meet the bar; typed entry stays primary).
