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
