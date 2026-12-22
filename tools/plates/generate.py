"""
Synthetic plate image generator (doc 06 section 3). Every plate is fake: random letters and digits in the shape of an
Indian registration, drawn with an open font on a drawn car back, then degraded. Same seed, same images.

  python tools/plates/generate.py --out .local/plates --count 300 --seed 4
Writes NNN.jpg and labels.json ({file: {text, style, tier, effects}}). The font is DejaVu Sans Bold, found in the
matplotlib package (Bitstream Vera licence, free to use); it is not copied into the repository.
"""

import argparse
import json
import math
import os
import random

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

STATES = ["MH", "KA", "DL", "TN", "GJ", "RJ", "UP", "WB", "KL", "TS"]
LETTERS = "ABCDEFGHJKLMNPRSTUVWXYZ"


def font(size: int) -> ImageFont.FreeTypeFont:
    import matplotlib

    d = os.path.join(os.path.dirname(matplotlib.__file__), "mpl-data", "fonts", "ttf")
    return ImageFont.truetype(os.path.join(d, "DejaVuSans-Bold.ttf"), size)


def fit(d: ImageDraw.ImageDraw, text: str, size: int, max_width: int) -> ImageFont.FreeTypeFont:
    """The largest font, up to `size`, in which the text fits inside the plate with a margin."""
    while size > 20:
        f = font(size)
        if d.textlength(text, font=f) <= max_width:
            return f
        size -= 2
    return font(size)


def make_text(rng: random.Random, style: str) -> str:
    if style == "bh":
        return f"{rng.randint(21, 27)}BH{rng.randint(1000, 9999)}{rng.choice(LETTERS)}{rng.choice(LETTERS)}"
    series = "".join(rng.choice(LETTERS) for _ in range(rng.choice([1, 2])))
    return f"{rng.choice(STATES)}{rng.randint(1, 49):02d}{series}{rng.randint(1000, 9999)}"


def draw_plate(text: str, style: str) -> Image.Image:
    bg, fg = {"standard": ("#f4f4f0", "#111"), "commercial": ("#f2c230", "#111"), "bh": ("#f4f4f0", "#111"),
              "twowheeler": ("#f4f4f0", "#111")}[style]
    if style == "twowheeler":
        # Two lines: state and district on top, the rest below.
        top, bottom = text[:4], text[4:]
        img = Image.new("RGB", (330, 230), bg)
        d = ImageDraw.Draw(img)
        d.rounded_rectangle((3, 3, 326, 226), 14, outline="#111", width=5)
        for i, t in enumerate((top, bottom)):
            f = fit(d, t, 96, 290)
            w = d.textlength(t, font=f)
            d.text(((330 - w) / 2, 18 + i * 100), t, fill=fg, font=f)
        return img
    img = Image.new("RGB", (560, 130), bg)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((3, 3, 556, 126), 12, outline="#111", width=5)
    f = fit(d, text, 84, 500)
    w = d.textlength(text, font=f)
    d.text(((560 - w) / 2, 65 - f.size * 0.62), text, fill=fg, font=f)
    return img


def perspective_coeffs(src, dst):
    a = []
    for (x, y), (u, v) in zip(src, dst):
        a.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        a.append([0, 0, 0, x, y, 1, -v * x, -v * y])
    b = [c for p in dst for c in p]
    return np.linalg.solve(np.array(a, float), np.array(b, float)).tolist()


def scene(rng, plate: Image.Image, tier: str):
    W, H = 1280, 960
    img = Image.new("RGB", (W, H), "#6d7176")
    d = ImageDraw.Draw(img)
    for y in range(H):  # ground and wall
        c = 118 - int(y / H * 40) if y < 560 else 70 + int((y - 560) / H * 30)
        d.line((0, y, W, y), fill=(c, c + 2, c + 5))
    body = rng.choice(["#b9bcc1", "#2d3036", "#8c1c1c", "#e8e8e6", "#1d3b66"])
    d.rounded_rectangle((200, 170, 1080, 760), 60, fill=body)
    d.rounded_rectangle((260, 220, 1020, 400), 30, fill="#1b2128")  # rear window
    for x in (250, 970):  # lights
        d.rounded_rectangle((x, 470, x + 70, 540), 12, fill="#a11")
    pw = rng.randint(330, 430) if tier != "hard" else rng.randint(260, 340)
    ph = int(pw * plate.height / plate.width)
    p = plate.resize((pw, ph))
    ang = {"easy": 3, "medium": 12, "hard": 14}[tier]
    skew = {"easy": 0.02, "medium": 0.07, "hard": 0.1}[tier]
    w2, h2 = p.size
    j = lambda: rng.uniform(-skew, skew)  # noqa: E731
    src = [(0, 0), (w2, 0), (w2, h2), (0, h2)]
    dst = [(w2 * (0 + j()), h2 * (0 + j())), (w2 * (1 + j()), h2 * (0 + j())),
           (w2 * (1 + j()), h2 * (1 + j())), (w2 * (0 + j()), h2 * (1 + j()))]
    # Perspective: the four corners move a little, so the plate is seen slightly from the side.
    pad = 40
    out_pts = [(x + pad, y + pad) for x, y in dst]
    p = p.convert("RGBA").transform(
        (w2 + 2 * pad, h2 + 2 * pad), Image.PERSPECTIVE, perspective_coeffs(out_pts, src), Image.BICUBIC
    )
    p = p.rotate(rng.uniform(-ang, ang), expand=True, resample=Image.BICUBIC)
    cx = (W - p.width) // 2 + rng.randint(-60, 60)
    cy = 560 + rng.randint(-30, 30) if p.height < 220 else 520
    img.paste(p, (cx, cy), p)
    return img, (cx, cy, p.width, p.height)


def degrade(rng, img: Image.Image, box, tier: str):
    effects = []
    if tier == "easy":
        img = img.filter(ImageFilter.GaussianBlur(rng.uniform(0, 0.8)))
        effects.append("slight-blur")
    elif tier == "medium":
        img = img.filter(ImageFilter.GaussianBlur(rng.uniform(1.0, 2.2)))
        effects.append("blur")
        arr = np.asarray(img).astype(np.float32)
        arr += rng.uniform(4, 10) * np.random.default_rng(rng.randint(0, 10**6)).standard_normal(arr.shape)
        img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
        effects.append("noise")
    else:
        kinds = rng.sample(["night", "glare", "heavy-blur", "dirt"], 2)
        x, y, w, h = box
        for k in kinds:
            if k == "night":
                arr = np.asarray(img).astype(np.float32) * 0.35
                arr += 14 * np.random.default_rng(rng.randint(0, 10**6)).standard_normal(arr.shape)
                img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
            elif k == "glare":
                ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
                gx = x + rng.randint(0, max(1, w // 2))
                ImageDraw.Draw(ov).polygon([(gx, y - 10), (gx + w // 4, y - 10), (gx + w // 4 - 40, y + h + 10),
                                            (gx - 40, y + h + 10)], fill=(255, 255, 240, 190))
                img = Image.alpha_composite(img.convert("RGBA"), ov.filter(ImageFilter.GaussianBlur(8))).convert("RGB")
            elif k == "heavy-blur":
                img = img.filter(ImageFilter.GaussianBlur(rng.uniform(3.0, 4.5)))
            else:
                ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
                od = ImageDraw.Draw(ov)
                for _ in range(14):
                    px, py = x + rng.randint(0, w), y + rng.randint(0, h)
                    r = rng.randint(6, 22)
                    od.ellipse((px - r, py - r, px + r, py + r), fill=(70, 55, 40, 150))
                img = Image.alpha_composite(img.convert("RGBA"), ov.filter(ImageFilter.GaussianBlur(3))).convert("RGB")
            effects.append(k)
    return img, effects


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--count", type=int, default=300)
    ap.add_argument("--seed", type=int, default=4)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    rng = random.Random(a.seed)
    styles = ["standard", "standard", "commercial", "twowheeler", "bh"]
    labels = {}
    for i in range(a.count):
        tier = ["easy", "medium", "hard"][i % 3]
        style = styles[(i // 3) % len(styles)]
        text = make_text(rng, style)
        plate = draw_plate(text, style)
        img, box = scene(rng, plate, tier)
        img, effects = degrade(rng, img, box, tier)
        name = f"{i + 1:03d}.jpg"
        img.save(os.path.join(a.out, name), quality=88)
        labels[name] = {"text": text, "style": style, "tier": tier, "effects": effects}
    with open(os.path.join(a.out, "labels.json"), "w") as f:
        json.dump(labels, f, indent=1)
    print(f"wrote {a.count} images to {a.out}")


if __name__ == "__main__":
    main()
