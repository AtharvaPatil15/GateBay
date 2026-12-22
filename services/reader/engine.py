"""
The engine behind the PlateReader interface. Three open-source parts, all permissively licensed (docs/data-sources.md):

  1. fast-alpr's detector finds the plate in the photo (MIT).
  2. Awiros-ANPR-OCR reads the plate. It is a PP-OCRv5 recogniser fine-tuned for Indian plates (Apache-2.0).
  3. fast-plate-ocr (global model, MIT) reads the same crop as a second opinion, and is the only reader when the
     Awiros model is not installed.

Each plate is read from crops of different width (a tight crop loses end characters, a loose one adds clutter); two
more are added when the first reading is not clearly right. The answers are voted, and a text shaped like a
real Indian plate beats one that is not.
"""

import io
import os

import numpy as np
from PIL import Image

from indian import fix, is_strict

DETECTOR = "yolo-v9-t-384-license-plate-end2end"
OCR = "cct-s-v2-global-model"
PADS = (0.12, 0.2, 0.3)
MAX_PLATES = 1
SURE = 0.7  # vote share at which pass 1 is accepted


class Engine:
    def __init__(self):
        from fast_alpr import ALPR

        self.alpr = ALPR(detector_model=DETECTOR, ocr_model=OCR)
        self.awiros = None
        if os.environ.get("READER_AWIROS", "1") != "0":
            try:
                from awiros import AwirosRecogniser

                self.awiros = AwirosRecogniser()
            except Exception as e:  # not installed or weights missing: fall back to the global model alone
                print(f"reader: Awiros model not loaded ({type(e).__name__}); using the global model only", flush=True)

    def describe(self) -> str:
        import importlib.metadata as m

        a = " + Awiros-ANPR-OCR (Indian plates)" if self.awiros else ""
        return f"fast-alpr {m.version('fast-alpr')} (detector {DETECTOR}, OCR {OCR}){a}, onnxruntime {m.version('onnxruntime')}"

    def _crops(self, img: np.ndarray, box, pad: float) -> np.ndarray:
        h, w = img.shape[:2]
        dx, dy = (box.x2 - box.x1) * pad, (box.y2 - box.y1) * pad
        x1, y1 = max(0, int(box.x1 - dx)), max(0, int(box.y1 - dy))
        x2, y2 = min(w, int(box.x2 + dx)), min(h, int(box.y2 + dy))
        return np.ascontiguousarray(img[y1:y2, x1:x2])

    def _read_crop(self, crop: np.ndarray) -> list[tuple[str, float]]:
        reads = []
        if self.awiros:
            reads.append(self.awiros.read(crop))
        o = self.alpr.ocr.predict(crop)
        if o is not None and o.text:
            c = o.confidence
            c = float(np.mean(c)) if isinstance(c, (list, tuple, np.ndarray)) else float(c)
            raw = "".join(ch for ch in o.text.upper() if ch.isalnum())
            reads.append((fix(raw), c * (0.8 if self.awiros else 1.0)))
        return reads

    def read(self, data: bytes) -> list[dict]:
        """Candidates best first: [{text, confidence}], plate text upper case without spaces.

        Pass 1 reads one crop (20% margin). If the winner is a plate-shaped text with most of the vote, that is the answer.
        Otherwise pass 2 adds a tighter and a wider crop. (Contrast enhancement for night and glare was tried and gave no gain.)
        """
        img = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))[:, :, ::-1]  # BGR for OpenCV
        detections = sorted(self.alpr.detector.predict(img), key=lambda d: -d.confidence)[:MAX_PLATES]
        scores: dict[str, float] = {}

        def run(pads: list[float]):
            for d in detections:
                for pad in pads:
                    crop = self._crops(img, d.bounding_box, pad)
                    if crop.size == 0:
                        continue
                    for text, conf in self._read_crop(crop):
                        if text:
                            # A text with the shape of a real plate counts in full; anything else is a long shot.
                            w = conf * float(d.confidence) * (1.0 if is_strict(text) else 0.25)
                            scores[text] = scores.get(text, 0.0) + w

        def decided() -> bool:
            if not scores:
                return False
            top = max(scores, key=lambda t: scores[t])
            return is_strict(top) and scores[top] / sum(scores.values()) >= SURE

        run([PADS[1]])
        if not decided():
            run([PADS[0], PADS[2]])
        if not scores:
            return []
        total = sum(scores.values())
        ranked = sorted(scores, key=lambda t: -scores[t])[:3]
        # Confidence is the share of the vote, so "many readings agree" is what makes the reader sure.
        return [{"text": t, "confidence": round(scores[t] / total, 4)} for t in ranked]
