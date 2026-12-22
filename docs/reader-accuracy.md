# Plate reader accuracy report

Run on 2026-12-22. Engine: fast-alpr 0.4.0 (detector yolo-v9-t-384-license-plate-end2end, OCR cct-s-v2-global-model) + Awiros-ANPR-OCR (Indian plates), onnxruntime 1.32.0.
Images: 300 synthetic plates per set, made by `tools/plates/generate.py` and labelled with the true text. The
**held-out set** (seed 99) was never used to choose or tune anything and decides the verdict. The **tuning set**
(seed 4) is what the engine setup was chosen on.

**Bar (written in doc 07 before the first run, not moved afterwards):** at least 90% exact match on easy and medium
images together, at least 75% on hard images (night, glare, heavy blur, dirt).

**Verdict on the held-out set: bar MET on easy and medium, NOT MET on hard.** Typed entry stays the primary way to identify a vehicle either way; the
guard always confirms the text before any decision runs.

## Held-out set (seed 99): the verdict

| Result | Rate | Bar | |
|--------|------|-----|---|
| Easy and medium | 94.5% (189/200) | 90% | met |
| Hard | 40.0% (40/100) | 75% | not met |

Reading time per image on this machine (CPU only): median 2225 ms, p95 4704 ms
(NFR-2 asks for p95 under 4 s).

By difficulty

| Tier | Exact | Rate |
|------|-------|------|
| easy | 95/100 | 95% |
| hard | 40/100 | 40% |
| medium | 94/100 | 94% |

By plate style

| Style | Exact | Rate |
|-------|-------|------|
| bh | 37/60 | 62% |
| commercial | 47/60 | 78% |
| standard | 101/120 | 84% |
| twowheeler | 44/60 | 73% |

By effect (an image can have several)

| Effect | Exact | Rate |
|--------|-------|------|
| blur | 94/100 | 94% |
| dirt | 34/58 | 59% |
| glare | 11/46 | 24% |
| heavy-blur | 19/47 | 40% |
| night | 16/49 | 33% |
| noise | 94/100 | 94% |
| slight-blur | 95/100 | 95% |

All 71 misses on this set

| File | True text | Read | Kind |
|------|-----------|------|------|
| 008.jpg | GJ14M5482 | (nothing) | medium, commercial |
| 009.jpg | WB05L6500 | WB60L6500 | hard, commercial |
| 012.jpg | DL48K2820 | DL48Z2880 | hard, twowheeler |
| 015.jpg | 27BH2645PW | 2H2451 | hard, bh |
| 024.jpg | KA47ZZ9998 | KA47Z9998 | hard, commercial |
| 027.jpg | MH47KW1534 | 1471534 | hard, twowheeler |
| 030.jpg | 26BH6218XF | 2BH62188F | hard, bh |
| 036.jpg | TN21VJ4917 | (nothing) | hard, standard |
| 039.jpg | RJ12LC6095 | II21C6095 | hard, commercial |
| 042.jpg | DL34T7868 | DL34T7668 | hard, twowheeler |
| 045.jpg | 26BH8573JB | (nothing) | hard, bh |
| 048.jpg | KA16H9729 | Q18 | hard, standard |
| 057.jpg | KA30DD3824 | KA30PA824 | hard, twowheeler |
| 060.jpg | 24BH5826FR | 24BH5826R | hard, bh |
| 066.jpg | UP24MH9218 | 7 | hard, standard |
| 069.jpg | TS49ZL6638 | TS49Z6638 | hard, commercial |
| 072.jpg | DL38T5605 | DI85 | hard, twowheeler |
| 075.jpg | 25BH1432XX | (nothing) | hard, bh |
| 078.jpg | TN27S4817 | (nothing) | hard, standard |
| 084.jpg | WB41Y9763 | WR41Y9763 | hard, commercial |
| 096.jpg | WB31VW6382 | (nothing) | hard, standard |
| 099.jpg | WB28Z4352 | WB22Z4352 | hard, commercial |
| 105.jpg | 27BH7005MV | (nothing) | hard, bh |
| 111.jpg | MH31BM8709 | ML21 | hard, standard |
| 114.jpg | UP10M4731 | UP10DM4731 | hard, commercial |
| 120.jpg | 26BH6417BT | 2BH64178 | hard, bh |
| 123.jpg | KA20W7630 | KA23MW7630 | hard, standard |
| 132.jpg | RJ08FK2445 | MH08FJH445 | hard, twowheeler |
| 133.jpg | 24BH6557SM | 24BH6575M | easy, bh |
| 134.jpg | 22BH1093DM | 22BH0930MM | medium, bh |
| 135.jpg | 21BH6845WS | HRPH45 | hard, bh |
| 138.jpg | TN27G3807 | (nothing) | hard, standard |
| 141.jpg | GJ05H8086 | GJ55H8086 | hard, standard |
| 146.jpg | WB04DR6244 | MB04DR244 | medium, twowheeler |
| 150.jpg | 25BH4639YX | 25BH4639K | hard, bh |
| 159.jpg | KA15J6721 | KA15I6721 | hard, commercial |
| 162.jpg | DL39SE4154 | DL39S154 | hard, twowheeler |
| 165.jpg | 23BH1983AF | 23BH1983A | hard, bh |
| 168.jpg | RJ31L7394 | (nothing) | hard, standard |
| 171.jpg | MH03D1282 | (nothing) | hard, standard |
| 177.jpg | TN08BL2317 | TN08BL3317 | hard, twowheeler |
| 192.jpg | RJ18P9298 | RJ18J298 | hard, twowheeler |
| 195.jpg | 27BH2340NT | 27BH2340TN | hard, bh |
| 207.jpg | MH32Z7245 | MH3 | hard, twowheeler |
| 208.jpg | 27BH5368UP | 27BH5368P | easy, bh |
| 210.jpg | 23BH7074JY | 23BH7074Y | hard, bh |
| 213.jpg | TS22PL9672 | MH2BA9472J | hard, standard |
| 216.jpg | RJ14S9501 | RU14S9501 | hard, standard |
| 222.jpg | KA01J5402 | KA01I5402 | hard, twowheeler |
| 224.jpg | 22BH5087YV | 22BH5087Y | medium, bh |
| 225.jpg | 26BH6099YS | (nothing) | hard, bh |
| 231.jpg | DL07G6125 | 0 | hard, standard |
| 237.jpg | MH20ZP2175 | MH20P2175 | hard, twowheeler |
| 240.jpg | 24BH1905GR | 24BH19050R | hard, bh |
| 243.jpg | RJ28W9333 | RJ28UW9333 | hard, standard |
| 248.jpg | KA08HV9110 | (nothing) | medium, commercial |
| 250.jpg | TN02HG6508 | TN02H6658 | easy, twowheeler |
| 258.jpg | RJ16G5380 | RJ16G5380D | hard, standard |
| 261.jpg | MH39M5152 | (nothing) | hard, standard |
| 264.jpg | TS15MK4733 | TH18BK4732 | hard, commercial |
| 270.jpg | 24BH8950VC | D6MHMKK | hard, bh |
| 273.jpg | KL43P5414 | KA43P5414 | hard, standard |
| 275.jpg | WB42YJ1713 | WB42V1713 | medium, standard |
| 279.jpg | DL06KD2164 | DL16KD2164 | hard, commercial |
| 282.jpg | TS20WR1214 | TS20MTS234 | hard, twowheeler |
| 283.jpg | 25BH5063HE | 25BH5063E | easy, bh |
| 285.jpg | 22BH4900BJ | 2H49008J | hard, bh |
| 294.jpg | TN30M6720 | TN30DH6720 | hard, commercial |
| 297.jpg | KL48KX8120 | KL48XMZ0 | hard, twowheeler |
| 298.jpg | 23BH9862SJ | 23BH9862J | easy, bh |
| 300.jpg | 26BH3470EU | 2BH3700 | hard, bh |

## Tuning set (seed 4): for comparison

| Result | Rate | Bar | |
|--------|------|-----|---|
| Easy and medium | 94.0% (188/200) | 90% | met |
| Hard | 36.0% (36/100) | 75% | not met |

Reading time per image on this machine (CPU only): median 2672 ms, p95 6897 ms
(NFR-2 asks for p95 under 4 s).

By difficulty

| Tier | Exact | Rate |
|------|-------|------|
| easy | 98/100 | 98% |
| hard | 36/100 | 36% |
| medium | 90/100 | 90% |

By plate style

| Style | Exact | Rate |
|-------|-------|------|
| bh | 34/60 | 57% |
| commercial | 50/60 | 83% |
| standard | 95/120 | 79% |
| twowheeler | 45/60 | 75% |

By effect (an image can have several)

| Effect | Exact | Rate |
|--------|-------|------|
| blur | 90/100 | 90% |
| dirt | 22/53 | 42% |
| glare | 14/47 | 30% |
| heavy-blur | 15/51 | 29% |
| night | 21/49 | 43% |
| noise | 90/100 | 90% |
| slight-blur | 98/100 | 98% |

## How the engine got here
The bar was fixed first. Everything below changed the engine's setup, never the bar. The order is the order things
happened, mistakes included.

1. **First measurements were unfair, and withdrawn.** The first four runs (global OCR model alone, then a wider
   detector box, then Indian format correction, then a larger global model) scored 20.0%, 36.5%, 46.5% and 51.5% on
   easy and medium images and 7% to 12% on hard ones. While investigating why BH-series plates scored 7%, the images
   turned out to be wrong: **the generator drew 10-character plates wider than the plate, so the last character was cut
   off.** Those numbers are not valid and are not used anywhere. The generator now shrinks the text to fit.
2. **Re-measured on corrected images** (every fourth image of the tuning set, 75 images): the global model alone, with
   the wider box and the format correction, scored 96% on easy and medium and 16% on hard.
3. **Other engines were looked for** (web search, then tried): RapidOCR (PaddleOCR models through ONNX, Apache-2.0)
   read fewer plates than the global model on a 40-image check. **Awiros-ANPR-OCR** (Apache-2.0 on its model card; a
   PP-OCRv5 recogniser fine-tuned for Indian plates) did better on hard images, so it was added as the main reader with
   the global model as a second opinion, over three crop widths with a vote and a preference for plate-shaped text:
   94% on easy and medium, 32% on hard.
4. **Contrast enhancement was tried for night and glare and dropped:** no gain, and slower. The hard images hide
   characters behind a glare band or dirt, which no enhancement can bring back.
5. **Speed:** reading the first crop alone and adding two more only when the answer is not clearly right brought the
   median from 1.7 s to 0.7 s and the 95th percentile from 5.2 s to 2.9 s, with the same accuracy.
6. **Then the setup was frozen** and measured once on a new set of images (seed 99) that nothing was tuned on. That set
   decides the verdict above.
7. **Speed on a quiet machine** (50 held-out images, nothing else running): median 0.8 s, 95th percentile 4.2 s. The
   timings in the tables above were taken while other work was using the processor, so they are higher. The
   95th percentile is just over the 4 s target in NFR-2 on this laptop CPU (hard images trigger the second pass);
   demo hardware is still to be measured. The app waits up to 6 s for the reader and then says to type the plate.

A review of the first version also found that the format-correction layer could rewrite a correct Delhi-style plate
such as `DL1SAB1234` into a different valid-looking one. It now leaves any text that already has a valid plate shape
alone (apart from snapping a state code that does not exist), and `TG` (Telangana) was added.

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
