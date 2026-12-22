"""
Reader accuracy script (doc 07 section 4). Runs the reader engine over labelled synthetic images and reports the
exact-match rate per tier, plate style and effect against the bar written in doc 07 BEFORE the first run: at least 90%
on easy and medium images together, at least 75% on hard ones.

The first image folder is the held-out set (a seed the engine was never tuned on) and decides the verdict; the second
is the tuning set, shown for comparison.

  python tools/plates/accuracy.py --heldout .local/plates-heldout --tuning .local/plates --out docs/reader-accuracy.md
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


def evaluate(eng: Engine, folder: str, every: int) -> dict:
    labels = json.load(open(os.path.join(folder, "labels.json")))
    rows, times = [], []
    for i, (name, lab) in enumerate(labels.items()):
        if i % every:
            continue
        data = open(os.path.join(folder, name), "rb").read()
        t = time.perf_counter()
        cands = eng.read(data)
        times.append(time.perf_counter() - t)
        top = cands[0]["text"] if cands else ""
        rows.append({"file": name, "want": lab["text"], "got": top, "ok": top == lab["text"], **lab})
    group = lambda key: collections.defaultdict(lambda: [0, 0])  # noqa: E731
    tier, style, effect = group(0), group(0), group(0)
    for r in rows:
        for d, k in ((tier, r["tier"]), (style, r["style"])):
            d[k][0] += r["ok"]
            d[k][1] += 1
        for e in r["effects"]:
            effect[e][0] += r["ok"]
            effect[e][1] += 1
    em = [r for r in rows if r["tier"] != "hard"]
    hd = [r for r in rows if r["tier"] == "hard"]
    times.sort()
    return {
        "rows": rows, "tier": tier, "style": style, "effect": effect,
        "em": (sum(r["ok"] for r in em), len(em)), "hd": (sum(r["ok"] for r in hd), len(hd)),
        "median": times[len(times) // 2], "p95": times[max(0, int(len(times) * 0.95) - 1)],
    }


def table(d) -> str:
    return "\n".join(f"| {k} | {v[0]}/{v[1]} | {100 * v[0] / v[1]:.0f}% |" for k, v in sorted(d.items()))


def section(title: str, r: dict, full: bool) -> str:
    em_rate, hd_rate = r["em"][0] / r["em"][1], r["hd"][0] / r["hd"][1]
    out = f"""## {title}

| Result | Rate | Bar | |
|--------|------|-----|---|
| Easy and medium | {em_rate * 100:.1f}% ({r['em'][0]}/{r['em'][1]}) | 90% | {'met' if em_rate >= BAR_EASY_MEDIUM else 'not met'} |
| Hard | {hd_rate * 100:.1f}% ({r['hd'][0]}/{r['hd'][1]}) | 75% | {'met' if hd_rate >= BAR_HARD else 'not met'} |

Reading time per image on this machine (CPU only): median {r['median'] * 1000:.0f} ms, p95 {r['p95'] * 1000:.0f} ms
(NFR-2 asks for p95 under 4 s).

By difficulty

| Tier | Exact | Rate |
|------|-------|------|
{table(r['tier'])}

By plate style

| Style | Exact | Rate |
|-------|-------|------|
{table(r['style'])}

By effect (an image can have several)

| Effect | Exact | Rate |
|--------|-------|------|
{table(r['effect'])}
"""
    if full:
        miss = "\n".join(
            f"| {x['file']} | {x['want']} | {x['got'] or '(nothing)'} | {x['tier']}, {x['style']} |"
            for x in r["rows"] if not x["ok"]
        )
        n = sum(1 for x in r["rows"] if not x["ok"])
        out += f"""
All {n} misses on this set

| File | True text | Read | Kind |
|------|-----------|------|------|
{miss}
"""
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--heldout", required=True)
    ap.add_argument("--tuning", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--every", type=int, default=1, help="use every Nth image (quick checks only)")
    a = ap.parse_args()
    eng = Engine()
    held = evaluate(eng, a.heldout, a.every)
    tune = evaluate(eng, a.tuning, a.every)
    em, hd = held["em"][0] / held["em"][1], held["hd"][0] / held["hd"][1]
    verdict = {
        (True, True): "bar MET on both",
        (True, False): "bar MET on easy and medium, NOT MET on hard",
        (False, True): "bar NOT MET on easy and medium, met on hard",
        (False, False): "bar NOT MET",
    }[(em >= BAR_EASY_MEDIUM, hd >= BAR_HARD)]
    hist = os.path.join(os.path.dirname(__file__), "history.md")
    history = open(hist, encoding="utf-8").read() if os.path.exists(hist) else ""
    n_held = sum(held["tier"][k][1] for k in held["tier"])
    out = f"""# Plate reader accuracy report

Run on {datetime.date.today().isoformat()}. Engine: {eng.describe()}.
Images: {n_held} synthetic plates per set, made by `tools/plates/generate.py` and labelled with the true text. The
**held-out set** (seed 99) was never used to choose or tune anything and decides the verdict. The **tuning set**
(seed 4) is what the engine setup was chosen on.

**Bar (written in doc 07 before the first run, not moved afterwards):** at least 90% exact match on easy and medium
images together, at least 75% on hard images (night, glare, heavy blur, dirt).

**Verdict on the held-out set: {verdict}.** Typed entry stays the primary way to identify a vehicle either way; the
guard always confirms the text before any decision runs.

{section('Held-out set (seed 99): the verdict', held, True)}
{section('Tuning set (seed 4): for comparison', tune, False)}
{history}
## Limits
- Synthetic images are cleaner and more regular than guard-phone photos: a flat drawn car back, one font, no motion
  blur from a moving car, no dirt texture, no foreign plates. All 300 images are 1280 by 960 with the plate 260 to 430 px
  wide. A phone photo from further away gives a much smaller plate, and the script does not test that.
- The script calls the engine directly; it does not go through the app's upload checks or the phone's resize.
- "Hard" images hide characters behind a glare band or dirt blobs. A reader cannot read what is covered, so the hard
  figure measures how well it guesses around occlusion, not how well it reads.
- The Indian-format layer (`services/reader/indian.py`) matches the shapes the generator makes (two-letter state, one
  or two series letters, four final digits); real plates also include other shapes. It leaves a text that already has a
  valid shape alone, apart from snapping an impossible state code.
- These numbers say the pipeline works and which effects hurt most. They do not predict accuracy on real plates in
  India. The Awiros model's own report (98.4% on its held-out Indian plates) is the authors' figure, not ours.
"""
    open(a.out, "w", encoding="utf-8").write(out)
    print(f"held-out easy+medium {em:.3f}  hard {hd:.3f}  -> {verdict}")


if __name__ == "__main__":
    main()
