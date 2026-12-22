"""
Reader accuracy script (doc 07 section 4). Runs the reader service's engine over the labelled synthetic images and
reports the exact-match rate per tier, per plate style and per effect, against the bar written in doc 07 BEFORE the
first run: at least 90% on easy and medium images together, at least 75% on hard ones.

  python tools/plates/accuracy.py --images .local/plates --out docs/reader-accuracy.md
Synthetic images are easier than real ones; the report says so and does not claim real-world accuracy.
"""

import argparse
import collections
import datetime
import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "services", "reader"))
from engine import Engine  # noqa: E402

BAR_EASY_MEDIUM = 0.90
BAR_HARD = 0.75


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    labels = json.load(open(os.path.join(a.images, "labels.json")))
    eng = Engine()
    rows, times = [], []
    for name, lab in labels.items():
        data = open(os.path.join(a.images, name), "rb").read()
        t = time.perf_counter()
        cands = eng.read(data)
        times.append(time.perf_counter() - t)
        top = cands[0]["text"] if cands else ""
        rows.append({"file": name, "want": lab["text"], "got": top, "ok": top == lab["text"], **lab})
    by = lambda key: collections.defaultdict(lambda: [0, 0])  # noqa: E731
    tier, style, effect = by(0), by(0), by(0)
    for r in rows:
        for d, k in ((tier, r["tier"]), (style, r["style"])):
            d[k][0] += r["ok"]
            d[k][1] += 1
        for e in r["effects"]:
            effect[e][0] += r["ok"]
            effect[e][1] += 1
    em = [r for r in rows if r["tier"] != "hard"]
    hd = [r for r in rows if r["tier"] == "hard"]
    em_rate = sum(r["ok"] for r in em) / len(em)
    hd_rate = sum(r["ok"] for r in hd) / len(hd)
    times.sort()
    p95 = times[int(len(times) * 0.95) - 1]
    verdict = "MET" if em_rate >= BAR_EASY_MEDIUM and hd_rate >= BAR_HARD else "NOT MET"
    pct = lambda d: "\n".join(f"| {k} | {v[0]}/{v[1]} | {100 * v[0] / v[1]:.0f}% |" for k, v in sorted(d.items()))  # noqa: E731
    miss = "\n".join(f"| {r['file']} | {r['want']} | {r['got'] or '(nothing)'} | {r['tier']}, {r['style']} |"
                     for r in rows if not r["ok"])[:6000]
    hist = os.path.join(os.path.dirname(__file__), "history.md")
    history = open(hist, encoding="utf-8").read() if os.path.exists(hist) else ""
    out = f"""# Plate reader accuracy report

Run on {datetime.date.today().isoformat()}. Engine: {eng.describe()}. Images: {len(rows)} synthetic plates made by
`tools/plates/generate.py` (seed 4), labelled with the true text.

**Bar (written in doc 07 before the first run, not moved afterwards):** at least 90% exact match on easy and medium
images together, at least 75% on hard images (night, glare, heavy blur, dirt).

| Result | Rate | Bar | |
|--------|------|-----|---|
| Easy and medium | {em_rate * 100:.1f}% ({sum(r['ok'] for r in em)}/{len(em)}) | 90% | {'met' if em_rate >= BAR_EASY_MEDIUM else 'not met'} |
| Hard | {hd_rate * 100:.1f}% ({sum(r['ok'] for r in hd)}/{len(hd)}) | 75% | {'met' if hd_rate >= BAR_HARD else 'not met'} |

**Verdict: bar {verdict}.** Typed entry stays the primary way to identify a vehicle either way; the guard always
confirms the text before any decision runs.

Reading time per image on this machine (CPU only): median {times[len(times) // 2] * 1000:.0f} ms, p95 {p95 * 1000:.0f} ms
(NFR-2 asks for p95 under 4 s).

## By difficulty
| Tier | Exact | Rate |
|------|-------|------|
{pct(tier)}

## By plate style
| Style | Exact | Rate |
|-------|-------|------|
{pct(style)}

## By effect (an image can have several)
| Effect | Exact | Rate |
|--------|-------|------|
{pct(effect)}

## Misses
| File | True text | Read | Kind |
|------|-----------|------|------|
{miss}

{history}
## Limits
Synthetic images are cleaner and more regular than guard-phone photos: a flat drawn car back, one font, no motion
blur from a moving car, no dirt texture, no foreign plates. These numbers say the pipeline works and show which
effects hurt most. They do not predict accuracy on real plates in India. The engine's models were not trained on this
generator's font, and its published models are global, not Indian-specific (see `docs/data-sources.md`).
"""
    open(a.out, "w", encoding="utf-8").write(out)
    print(f"easy+medium {em_rate:.3f}  hard {hd_rate:.3f}  -> {verdict}")


if __name__ == "__main__":
    main()
