# GateBay design direction v2

Why: v1 screens read as generic AI output. Stitch design system "GateBay Signal v2" (asset 8036232631510180365) replaces v1.

## What was wrong in v1 (critique)
1. Everything was a bordered, rounded card inside another card, so nothing had hierarchy.
2. Icon tiles, filled pills and letter-spaced uppercase labels on every element.
3. Product name and tagline repeated in the top bar ("GateBay Signal"), invented version numbers (v2.4).
4. Number plates wrapped onto two lines, which breaks the product's central object.
5. Guard phone headers were inconsistent and wrapped ("T...", "Not synced" on two lines); demo strip colour changed between screens.
6. Condensed display type on every headline competed with the decision word.
7. Tables clipped their action column; stat tiles carried icons that told the user nothing.

## v2 rules
- Neutral surfaces, one deep blue accent. Green, amber, red only for ALLOWED, ASK, DENIED and request status.
- IBM Plex Sans throughout, IBM Plex Mono for plates and codes. Hierarchy by size and weight.
- Flat: no shadows, gradients, tinted cards. Hairline dividers. At most one card level.
- Console: dark slate rail, plain KPI numbers, tables as the main pattern, status as text with a dot.
- Guard phone: one compact header row, decision as a solid colour block with the word in large bold type, one primary action pinned to the bottom.
- Plates always on one line.
- 4px radius. 44px desktop and 52px phone controls.

## Proof screens (v2-test/)
- guard-allowed-v2.png (Stitch screen 722509e9f5104f7e8fa1e00beeea6d8d)
- company-dashboard-v2.png (Stitch screen 808d44ccb6c1465ead4b50fc1b150a00)
