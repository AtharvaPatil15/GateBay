"""
Recogniser for Indian plates: Awiros-ANPR-OCR (Hugging Face `Awiros/anpr-ocr`, Apache-2.0 as declared on the model
card and in its LICENSE file), a PP-OCRv5 text recogniser fine-tuned by its authors on Indian plates. It reads a
cropped plate, one row or two. The loading and preprocessing follow the model's own `test.py`; the model is built with
the PaddleOCR code (Apache-2.0), which the service finds through PADDLEOCR_DIR.
"""

import copy
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(__file__)
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
IMAGE_SHAPE = [3, 48, 320]
CONFIG = {
    "model_type": "rec",
    "algorithm": "SVTR_HGNet",
    "Transform": None,
    "Backbone": {"name": "PPHGNetV2_B4", "text_rec": True},
    "Head": {
        "name": "MultiHead",
        "out_channels_list": {"CTCLabelDecode": 64, "NRTRLabelDecode": 67},
        "head_list": [
            {"CTCHead": {"Neck": {"name": "svtr", "dims": 120, "depth": 2, "hidden_dims": 120,
                                  "kernel_size": [1, 3], "use_guide": True}, "Head": {"fc_decay": 1e-05}}},
            {"NRTRHead": {"nrtr_dim": 384, "max_text_length": 25}},
        ],
    },
}


def _prepare(img_bgr: np.ndarray) -> np.ndarray:
    _, h, w = IMAGE_SHAPE
    ratio = h / img_bgr.shape[0]
    new_w = min(int(img_bgr.shape[1] * ratio), w)
    img = cv2.resize(img_bgr, (new_w, h))
    if new_w < w:
        padded = np.zeros((h, w, 3), dtype=np.uint8)
        padded[:, :new_w, :] = img
        img = padded
    img = (img.astype(np.float32) / 255.0 - 0.5) / 0.5
    return img.transpose((2, 0, 1))


class AwirosRecogniser:
    def __init__(self, model_dir: str | None = None, paddleocr_dir: str | None = None):
        model_dir = model_dir or os.environ.get("AWIROS_DIR") or os.path.join(ROOT, ".local", "models", "awiros")
        pdir = paddleocr_dir or os.environ.get("PADDLEOCR_DIR") or os.path.join(ROOT, ".local", "PaddleOCR")
        if pdir not in sys.path:
            sys.path.insert(0, pdir)
        import paddle
        from ppocr.modeling.architectures import build_model
        from ppocr.postprocess import build_post_process
        from safetensors.numpy import load_file

        paddle.set_device("cpu")
        self.paddle = paddle
        self.post = build_post_process(
            {"name": "CTCLabelDecode", "character_dict_path": os.path.join(model_dir, "en_dict.txt"),
             "use_space_char": True}
        )
        self.model = build_model(copy.deepcopy(CONFIG))
        self.model.eval()
        self.model.set_state_dict({k: paddle.to_tensor(v) for k, v in load_file(os.path.join(model_dir, "model.safetensors")).items()})

    def read(self, crop_bgr: np.ndarray) -> tuple[str, float]:
        x = self.paddle.to_tensor(np.expand_dims(_prepare(crop_bgr), 0))
        with self.paddle.no_grad():
            preds = self.model(x)
        t = preds.get("ctc", next(iter(preds.values()))) if isinstance(preds, dict) else (
            preds[0] if isinstance(preds, (list, tuple)) else preds)
        out = self.post(t.numpy())
        text, conf = out[0] if out else ("", 0.0)
        return "".join(ch for ch in text.upper() if ch.isalnum()), float(conf)
