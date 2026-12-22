"""
Fetches what the Indian-plate reader needs, at pinned versions, into .local (nothing here is committed):
  - the Awiros-ANPR-OCR weights, dictionary and licence from Hugging Face (Awiros/anpr-ocr, Apache-2.0)
  - the PaddleOCR source (Apache-2.0), which builds the model
The weights are checked against a SHA-256 so a changed file is noticed. Run once:  npm run reader:models
"""

import hashlib
import os
import shutil
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MODEL_REPO, MODEL_REV = "Awiros/anpr-ocr", "eadbc5ae4faa8284c8a547a60142fd555c3059ca"
WEIGHTS_SHA256 = "f9f1264e0c115a239ca6d6700a74ceffab17168b75dafc6c169c232012c68e47"
PADDLE_REPO, PADDLE_REV = "https://github.com/PaddlePaddle/PaddleOCR.git", "5cf92330404ea5860077b488557bdce2268e980e"


def main():
    from huggingface_hub import hf_hub_download

    out = os.path.join(ROOT, ".local", "models", "awiros")
    os.makedirs(out, exist_ok=True)
    for f in ("model.safetensors", "en_dict.txt", "LICENSE"):
        shutil.copy(hf_hub_download(MODEL_REPO, f, revision=MODEL_REV), os.path.join(out, f))
    h = hashlib.sha256(open(os.path.join(out, "model.safetensors"), "rb").read()).hexdigest()
    if h != WEIGHTS_SHA256:
        sys.exit(f"model.safetensors does not match the pinned checksum ({h}); not using it")
    print("Awiros weights ok")

    pdir = os.path.join(ROOT, ".local", "PaddleOCR")
    if not os.path.isdir(os.path.join(pdir, "ppocr")):
        subprocess.check_call(["git", "init", "-q", pdir])
        subprocess.check_call(["git", "-C", pdir, "fetch", "-q", "--depth", "1", PADDLE_REPO, PADDLE_REV])
        subprocess.check_call(["git", "-C", pdir, "checkout", "-q", "FETCH_HEAD"])
    print("PaddleOCR source ok")


if __name__ == "__main__":
    main()
