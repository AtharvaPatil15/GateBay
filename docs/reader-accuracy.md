# Plate reader accuracy report

Run on 2026-12-22. Engine: fast-alpr 0.4.0 (detector yolo-v9-t-384-license-plate-end2end, OCR cct-s-v2-global-model), onnxruntime 1.32.0. Images: 300 synthetic plates made by
`tools/plates/generate.py` (seed 4), labelled with the true text.

**Bar (written in doc 07 before the first run, not moved afterwards):** at least 90% exact match on easy and medium
images together, at least 75% on hard images (night, glare, heavy blur, dirt).

| Result | Rate | Bar | |
|--------|------|-----|---|
| Easy and medium | 51.5% (103/200) | 90% | not met |
| Hard | 11.0% (11/100) | 75% | not met |

**Verdict: bar NOT MET.** Typed entry stays the primary way to identify a vehicle either way; the guard always
confirms the text before any decision runs.

Reading time per image on this machine (CPU only): median 124 ms, p95 204 ms
(NFR-2 asks for p95 under 4 s).

## By difficulty
| Tier | Exact | Rate |
|------|-------|------|
| easy | 55/100 | 55% |
| hard | 11/100 | 11% |
| medium | 48/100 | 48% |

## By plate style
| Style | Exact | Rate |
|-------|-------|------|
| bh | 8/60 | 13% |
| commercial | 32/60 | 53% |
| standard | 54/120 | 45% |
| twowheeler | 20/60 | 33% |

## By effect (an image can have several)
| Effect | Exact | Rate |
|--------|-------|------|
| blur | 48/100 | 48% |
| dirt | 8/53 | 15% |
| glare | 3/47 | 6% |
| heavy-blur | 4/51 | 8% |
| night | 7/49 | 14% |
| noise | 48/100 | 48% |
| slight-blur | 55/100 | 55% |

## Misses
| File | True text | Read | Kind |
|------|-----------|------|------|
| 003.jpg | TS46AK6107 | NAA6A00 | hard, standard |
| 004.jpg | KA19WY4136 | AI99WY413 | easy, standard |
| 006.jpg | WB27GH9059 | V827GH90 | hard, standard |
| 007.jpg | TS26VD1663 | FS26VD1663 | easy, commercial |
| 008.jpg | WB05LN5588 | WB05LN558 | medium, commercial |
| 009.jpg | TS17A2898 | TS17Z2898 | hard, commercial |
| 011.jpg | TN12KM1027 | TN12M102 | medium, twowheeler |
| 012.jpg | KA39EP3358 | (nothing) | hard, twowheeler |
| 014.jpg | 25BH5962ZN | SBH596622 | medium, bh |
| 015.jpg | 21BH5117FU | 11H51177 | hard, bh |
| 018.jpg | UP10T4523 | (nothing) | hard, standard |
| 021.jpg | KA16XL6177 | (nothing) | hard, standard |
| 023.jpg | TS26KN1557 | SZ26KN155 | medium, commercial |
| 024.jpg | UP21PX4443 | UP207M44 | hard, commercial |
| 025.jpg | WB49YG2868 | WB49C6886 | easy, twowheeler |
| 027.jpg | GJ46Y9091 | 3J6999 | hard, twowheeler |
| 028.jpg | 25BH1890CS | P5BH1890CS | easy, bh |
| 029.jpg | 22BH5678HP | 22BH5678H | medium, bh |
| 030.jpg | 27BH4226SS | 77HHA2265 | hard, bh |
| 032.jpg | UP44G2311 | (nothing) | medium, standard |
| 033.jpg | KL41CC6546 | 341CC654 | hard, standard |
| 034.jpg | MH11W1707 | MH11W170 | easy, standard |
| 036.jpg | KA15L6382 | KA56338 | hard, standard |
| 037.jpg | WB25FC9601 | WB25FC960 | easy, commercial |
| 039.jpg | TN34S6811 | N346681 | hard, commercial |
| 041.jpg | KA40YX5116 | KA40X511 | medium, twowheeler |
| 042.jpg | WB46E8012 | WB46G8012 | hard, twowheeler |
| 043.jpg | 25BH5456AD | E5BH5456AL | easy, bh |
| 044.jpg | 23BH1522GG | 3BH1522G | medium, bh |
| 045.jpg | 24BH5464JE | 24BH5464I | hard, bh |
| 046.jpg | UP48VA3111 | JP48VA3111 | easy, standard |
| 048.jpg | RJ17CX9864 | 111XC98 | hard, standard |
| 050.jpg | KA17VF1280 | KA17VF1286 | medium, standard |
| 051.jpg | WB12TW3055 | BI12TW305 | hard, standard |
| 054.jpg | MH34LV4480 | (nothing) | hard, commercial |
| 057.jpg | UP29GC8461 | UP29C846 | hard, twowheeler |
| 059.jpg | 26BH5461GF | 26BH5461G | medium, bh |
| 060.jpg | 26BH5765YP | (nothing) | hard, bh |
| 063.jpg | DL39S7369 | DL95789 | hard, standard |
| 066.jpg | RJ33EY9242 | 33339Y242 | hard, standard |
| 070.jpg | KL16EP4320 | KL16P432 | easy, twowheeler |
| 071.jpg | GJ17XY5126 | GJ17Y5122 | medium, twowheeler |
| 072.jpg | TS10F2941 | TS102941 | hard, twowheeler |
| 073.jpg | 22BH6179CV | 22BH6179C | easy, bh |
| 074.jpg | 24BH8926DV | 44BH8926D | medium, bh |
| 075.jpg | 27BH2233EZ | 7JH2233E | hard, bh |
| 077.jpg | UP33LW7423 | JP33LW7423 | medium, standard |
| 078.jpg | TN49DE2066 | N49DE006 | hard, standard |
| 081.jpg | KA01C6635 | KAOC6635 | hard, standard |
| 085.jpg | DL15KB8692 | DL15B8669 | easy, twowheeler |
| 087.jpg | DL19WC2696 | DL19VC269 | hard, twowheeler |
| 088.jpg | 23BH7818MZ | 3BH7B188M | easy, bh |
| 089.jpg | 27BH6894LW | 7BH6B9441 | medium, bh |
| 090.jpg | 25BH6750MT | BH3750M | hard, bh |
| 093.jpg | RJ02FZ8227 | RGFE824 | hard, standard |
| 096.jpg | DL37PN6674 | (nothing) | hard, standard |
| 099.jpg | KL12YL1284 | LI2YL1284 | hard, commercial |
| 102.jpg | UP49J8371 | UP49371 | hard, twowheeler |
| 104.jpg | 23BH2491VT | 3BH2491V | medium, bh |
| 105.jpg | 26BH1855DF | 6BM18550 | hard, bh |
| 107.jpg | MH40HV9828 | JH40HV982 | medium, standard |
| 108.jpg | TN05PR5354 | NO5PR5535 | hard, standard |
| 109.jpg | UP39ZG9594 | JP39ZG9594 | easy, standard |
| 110.jpg | UP36J4335 | UP36I4335 | medium, standard |
| 111.jpg | WB19B4920 | V9198492 | hard, standard |
| 114.jpg | KL17F9129 | KL7F9129 | hard, commercial |
| 115.jpg | DL18V9115 | DL18W9115 | easy, twowheeler |
| 116.jpg | GJ30GV6072 | GJ30SV607 | medium, twowheeler |
| 118.jpg | 25BH2903ZN | P5BH2903ZN | easy, bh |
| 119.jpg | 22BH7167EG | 22BH7167EC | medium, bh |
| 120.jpg | 27BH3878LH | BH3878LH | hard, bh |
| 123.jpg | UP37XL2747 | (nothing) | hard, standard |
| 124.jpg | TN35SE5874 | FN35SE5874 | easy, standard |
| 126.jpg | TN35W4890 | 35W4890 | hard, standard |
| 127.jpg | KL31NC2081 | KL31NC208 | easy, commercial |
| 128.jpg | KL46KY4987 | KL46KY498 | medium, commercial |
| 129.jpg | DL41GL5000 | DAG05004 | hard, commercial |
| 130.jpg | TS21BH2708 | TS21H270 | easy, twowheeler |
| 131.jpg | KA16T2483 | KA16O2483 | medium, twowheeler |
| 132.jpg | WB13GX8405 | NB137840 | hard, twowheeler |
| 133.jpg | 25BH6096SU | E5BH6096SQ | easy, bh |
| 134.jpg | 22BH7896LH | 22BH7896LF | medium, bh |
| 135.jpg | 27BH2516UP | (nothing) | hard, bh |
| 137.jpg | KL40GD6254 | KL40G0625 | medium, standard |
| 138.jpg | TS03U8572 | 76330857 | hard, standard |
| 142.jpg | MH42JC9431 | MH42JC943 | easy, commercial |
| 144.jpg | UP31AD3229 | 23AA3322 | hard, commercial |
| 145.jpg | DL09AR8390 | DL09R8339 | easy, twowheeler |
| 149.jpg | 27BH1225SY | 27BH1225S | medium, bh |
| 150.jpg | 24BH4541YK | AH45411Y | hard, bh |
| 151.jpg | WB29HJ5419 | WB29HJ541 | easy, standard |
| 152.jpg | KL06MF2512 | KL06MF251 | medium, standard |
| 153.jpg | RJ31ED6431 | I31ED6431 | hard, standard |
| 154.jpg | TN31AU1490 | FN31AU1490 | easy, standard |
| 155.jpg | RJ37VH1393 | 3J37VH139E | medium, standard |
| 156.jpg | UP22PG5398 | JP226539 | hard, standard |
| 159.jpg | UP11G7394 | UPD07799 | hard, commercial |
| 160.jpg | WB31NB4206 | WB31J8420 | easy, twowheeler |
| 162.jpg | RJ08UK2952 | RJ08K295 | hard, twowheeler |
| 163.jpg | 23BH9130FR | 23BH9130FF | easy, bh |
| 164.jpg | 25BH9230VM | SBH9Z30VN | medium, bh |
| 165.jpg | 26BH2352UV | 74 | hard, bh |
| 167.jpg | KL01EV6104 | KL01EV610 | medium, standard |
| 168.jpg | MH23TH7859 | 23TH785 | hard, standard |
| 170.jpg | MH07YL1321 | MH07Y1132 | medium, standard |
| 174.jpg | DL39W3460 | (nothing) | hard, commercial |
| 175.jpg | RJ13PG8189 | RJ13G8188 | easy, twowheeler |
| 177.jpg | UP27ET1109 | UP27T110 | hard, twowheeler |
| 179.jpg | 23BH7294RK | 3BH77Z94RW | medium, bh |
| 180.jpg | 24BH2615BB | (nothing) | hard, bh |
| 182.jpg | WB24NA1710 | WB24NA171 | medium, standard |
| 185.jpg | TN09XR2102 | N99XRR2103 | medium, standard |
| 186.jpg | DL26M6065 | (nothing) | hard, standard |
| 18

## Runs, in order
All on the same 300 images, with the bar fixed in advance. Each change was a change to the engine's setup, never to the bar.

| Run | Setup | Easy and medium | Hard |
|-----|-------|-----------------|------|
| 1 | fast-alpr defaults (detector `yolo-v9-t-384`, OCR `cct-xs-v2-global-model`) | 20.0% | 7.0% |
| 2 | + the detector box widened by 12% on each side before reading (the tight box cost first and last characters) | 36.5% | 9.0% |
| 3 | + Indian format correction (O/0, I/1, state code snapped to a valid one; `services/reader/indian.py`) | 46.5% | 12.0% |
| 4 | + larger OCR model `cct-s-v2-global-model` (chosen on a 40-image easy subset: 25/40 against 19/40; the `global-plates-mobile-vit-v2-model` read 0/40, the v1 models 6 to 7/40) | 51.5% | 11.0% |

Run 4 is the engine that ships. Tuning stopped there: the remaining misses are mostly a dropped first or last
character and letters the model has not seen in this font, and chasing the bar further on synthetic images would
tune to the generator rather than to plates.

## Limits
Synthetic images are cleaner and more regular than guard-phone photos: a flat drawn car back, one font, no motion
blur from a moving car, no dirt texture, no foreign plates. These numbers say the pipeline works and show which
effects hurt most. They do not predict accuracy on real plates in India. The engine's models were not trained on this
generator's font, and its published models are global, not Indian-specific (see `docs/data-sources.md`).
