# Exploratory sessions, 2026-12-22

Build: commit `cde6e1f` plus uncommitted Stage 5 work being edited during the session. Environment: the local dev server, headless Chromium at 1366, 390 and 320 px, synthetic data.

Covered in part: EX-01, EX-02, EX-03, EX-06 and the narrow-screen side of EX-09. Short scripted probes, not full time-boxed sessions. EX-04, EX-05, EX-07, EX-08, EX-10 and EX-11 were not run.

## Defects

| # | Sev | Finding | Steps | Expected / actual | Case |
|---|-----|---------|-------|-------------------|------|
| 1 | S2 | On a phone the console has no menu and no sign-out | Sign in as manager, 390 px, open Requests | Navigation and sign-out reachable / no visible link and no Sign out button (the side rail is hidden at 820 px and below with nothing in its place) | A11Y-005 |
| 2 | S2 | On a phone the request cannot be answered properly | Same, with a request waiting | Purpose, Approve and Decline visible / Approve cut off, Decline off screen, Purpose not shown ([screenshot](evidence/390-requests.png)) | A11Y-005 |
| 3 | S2 | A link can show "Approved" when nothing was approved | Open a valid approval link with `?done=approved` added | Normal page with buttons / success message while the request stays PENDING; `?done=declined` does the same ([screenshot](evidence/spoof-approved.png)) | APR-011 |
| 4 | S3 | Invalid plates give a server error at the gate | Guard checks `AB1`, `AB#12345`, 13 characters or a Cyrillic look-alike | "The plate is too short" and so on / HTTP 500, "Something went wrong" | GATE-005 |
| 5 | S3 | A NUL character in vehicle search crashes the page | Open `/vehicles?q=%00` | Empty result / HTTP 500, "This page couldn't load" (database error) | SEC-009 |
| 6 | S3 | Times are UTC on console pages, local on the gate | Compare the gate's inside list with Gate log | Same India time / 05:02 pm on the gate, 11:32 in the log | LOG-003 |
| 7 | S3 | Any page can be made to show a success message | Open `/vehicles?ok=password_set` | No message / "Password set. You can sign in now." | new |
| 8 | S3 | Vague errors, and typed input is lost | Invite an existing email; import a CSV with no plate column, an unclosed quote or nothing | A message that names the problem / "Something went wrong"; the invite form is emptied | INV-003, CSV-004 |
| 9 | S3 | A pending request disappears from the guard screen on reload | Ask the company, reload | Card restored / gone (known issue 31) | REQ-006 |
| 10 | S3 | Tables on a phone drop columns with no sign | 390 px: Gate log, People, Vehicles, Companies, Requests | All facts reachable / the third column is hidden (In or Out, Role, Type, Inside now, Result) | A11Y-005 |
| 11 | S4 | Overview and Gate log scroll sideways at 320 px | Open each | No horizontal scroll / 155 px and 53 px of overflow | A11Y-003 |
| 12 | S4 | Overview still says approvals are not released | Open Overview | Current wording / "approvals arrive in the next release" | OVR-002 |

**About finding 4:** the source looks right (`gate.ts` raises an "invalid plate" error that should return 400). The likely cause is that the running dev server holds classes from before a code reload, so the error type is not recognised. Confirm on a freshly started server before fixing.

## Held up

- Double tap on "Ask the company" created one request.
- Back button after sign-out showed the sign-in page.
- Junk `cursor`, `company`, `from` and `shown` values, and junk link tokens, were handled.

## Test data correction

Approval links are not shown in `/dev/outbox`; request messages are stored in the `notification` table (`body_rendered`). The cases that need such a link now say so.

## Left behind in the local database

One cancelled request for plate `MH99QA5776`, its messages, and the test sign-in sessions.
