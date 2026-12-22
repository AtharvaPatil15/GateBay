## Runs, in order

All on the same 300 images, with the bar fixed in advance. Each change was a change to the engine's setup, never to the bar.

| Run | Setup                                                                                                                                                                          | Easy and medium | Hard  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- | ----- |
| 1   | fast-alpr defaults (detector `yolo-v9-t-384`, OCR `cct-xs-v2-global-model`)                                                                                                    | 20.0%           | 7.0%  |
| 2   | + the detector box widened by 12% on each side before reading (the tight box cost first and last characters)                                                                   | 36.5%           | 9.0%  |
| 3   | + Indian format correction (O/0, I/1, state code snapped to a valid one; `services/reader/indian.py`)                                                                          | 46.5%           | 12.0% |
| 4   | + larger OCR model `cct-s-v2-global-model` (chosen on a 40-image easy subset: 25/40 against 19/40; the `global-plates-mobile-vit-v2-model` read 0/40, the v1 models 6 to 7/40) | 51.5%           | 11.0% |

Run 4 is the engine that ships. Tuning stopped there: the remaining misses are mostly a dropped first or last
character and letters the model has not seen in this font, and chasing the bar further on synthetic images would
tune to the generator rather than to plates.
