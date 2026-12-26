# Exploratory testing

The scripted cases check what we expect. Exploratory sessions look for what nobody thought to write down. Each session has one mission, a time box and notes; anything that repeats becomes a scripted case or a defect.

## How to run a session

- Time box of 30 to 60 minutes, one charter, one tester, no script.
- Note as you go: what you tried, what surprised you, questions, bugs (with steps and a screenshot).
- End with a short debrief: coverage (what was and was not touched), findings, next charter.
- Local or test data only. Put settings back when you finish.

## Heuristics to apply to any screen

| Heuristic | Try |
|-----------|-----|
| Interrupt | Reload, back, forward, close the tab, lock the phone, lose the network, in the middle of an action |
| Repeat | Double tap, submit twice, two tabs, two people on one record |
| Edges | Empty, one, many, maximum, maximum plus one, very long words, emoji, Devanagari, `=1+1`, `<script>` |
| Time | Midnight IST, month end, expiry while the page is open, wrong device clock |
| Identity | Signed out, wrong role, stale tab after sign-out, edited hidden fields and URLs |
| Environment | 320 px wide, 200% zoom, slow 3G, keyboard only, screen reader |
| Consistency | Same fact on two screens: counts, times, names, status words |

## Charters

| Id | Mission: explore... | Looking for | Box | Priority |
|----|---------------------|-------------|-----|----------|
| EX-01 | the guard screen as a hurried guard on a 390 px phone, with typos, double taps and back button | wrong admit, double events, lost state, unclear result | 45 m | 1 |
| EX-02 | the approval and pass links with edited URLs, old tabs and a second device | false success, answer changed, information leak | 30 m | 1 |
| EX-03 | every console form with bad and extreme input | generic errors, lost typed data, server errors, layout breaks | 60 m | 1 |
| EX-04 | going offline and online at awkward moments | lost or doubled events, misleading banner | 45 m | 1 |
| EX-05 | a company admin trying to see or change another company | cross-company read or write | 45 m | 1 |
| EX-06 | the same numbers and times across overview, log, export, guard screen and passes | disagreement, time zone mistakes, stale text | 30 m | 2 |
| EX-07 | every empty state, as a brand-new building | dead ends, missing next step | 30 m | 2 |
| EX-08 | Hindi and Marathi on a small screen | clipping, untranslated text, odd wording | 30 m | 2 |
| EX-09 | keyboard only, 200% zoom and a screen reader | unreachable controls, silent changes | 45 m | 2 |
| EX-10 | photo reading with real, bad and misleading pictures | confident wrong reads, stuck states | 45 m | 2 |
| EX-11 | the demo sandbox as a stranger (once Stage 5 is finished) | confusion, escape from the sandbox, broken tour | 45 m | 1 |

## Session notes template

```
Charter:            Tester:            Date:            Build (commit):
Environment (browser, size, network):
Tried:
Findings (bug / question / idea):
Not covered:
Follow-up (cases to add, next charter):
```
