"""The one open-source engine behind the PlateReader interface: fast-alpr (detector + OCR), all MIT code."""

import io

import numpy as np
from PIL import Image

from indian import fix

DETECTOR = "yolo-v9-t-384-license-plate-end2end"
OCR = "cct-s-v2-global-model"
PAD = 0.12


class Engine:
    def __init__(self):
        from fast_alpr import ALPR

        self.alpr = ALPR(detector_model=DETECTOR, ocr_model=OCR)

    def describe(self) -> str:
        import importlib.metadata as m

        return f"fast-alpr {m.version('fast-alpr')} (detector {DETECTOR}, OCR {OCR}), onnxruntime {m.version('onnxruntime')}"

    def read(self, data: bytes, pad: float = PAD) -> list[dict]:
        """Candidates best first: [{text, confidence}], plate text upper case without spaces.

        The detector's box is tight and the OCR then loses the first or last character, so the box is widened by
        `pad` of its size on each side before the text is read (accuracy run 2 in docs/reader-accuracy.md).
        """
        img = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"))[:, :, ::-1]  # BGR for OpenCV
        h, w = img.shape[:2]
        out = []
        for d in self.alpr.detector.predict(img):
            b = d.bounding_box
            dx, dy = (b.x2 - b.x1) * pad, (b.y2 - b.y1) * pad
            x1, y1 = max(0, int(b.x1 - dx)), max(0, int(b.y1 - dy))
            x2, y2 = min(w, int(b.x2 + dx)), min(h, int(b.y2 + dy))
            o = self.alpr.ocr.predict(img[y1:y2, x1:x2])
            if o is None or not o.text:
                continue
            conf = o.confidence
            conf = float(np.mean(conf)) if isinstance(conf, (list, tuple, np.ndarray)) else float(conf)
            raw = "".join(ch for ch in o.text.upper() if ch.isalnum())
            score = round(conf * float(d.confidence), 4)
            out.append({"text": fix(raw), "confidence": score})
            if fix(raw) != raw:  # keep what the model said as a lower candidate
                out.append({"text": raw, "confidence": round(score * 0.5, 4)})
        out.sort(key=lambda c: -c["confidence"])
        return out[:3]
