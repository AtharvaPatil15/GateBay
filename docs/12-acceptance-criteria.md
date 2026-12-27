# 12 · Acceptance criteria

Owner: product · Date: 2026-12-22 · Basis: `01-PRD.md` and the code in the working tree on that date.

A feature is **done** when every criterion under it is met and shown by a test or a recorded check.

## Update 2026-12-26

Work done after this table was written. The table below still shows the state on 2026-12-22.

- **Now pass, with an automated test:** AC-OFF-7, AC-OFF-8 (offline warnings); AC-LINK-4, AC-ALL-7 (messages cannot be faked from the address); AC-ALL-9 (phone menu and layout); AC-CSV-6 (CSV headings); AC-ALL-8 (building time zone); AC-RET-1 (old data is deleted).
- **Changed, not separately tested:** AC-ALL-6, AC-PPL-6, AC-VEH-6, AC-CO-4, AC-CO-5, AC-BLK-3, AC-OVR-4.
- **Now pass too (2026-12-27):** AC-AUTH-12, AC-PPL-7, AC-SET-4, AC-REQ-16, AC-LOG-4, AC-PASS-2, AC-AUD-2, and with tests now: AC-ALL-6, AC-PPL-6, AC-VEH-6, AC-CO-4, AC-CO-5, AC-BLK-3, AC-OVR-4.
- **Also now pass (2026-12-27, later):** AC-PASS-10 (scan a pass QR code, not tried on a real phone camera), AC-DEV-4 (entries of a revoked phone are held for review).
- **Needs one setting when hosting:** documentation links in the demo (AC-DEMO-9). The repository is public now; set `DEMO_REPO_URL` to its address.

## How to read the status column

| Status | Meaning |
|--------|---------|
| **Tested** | The code does it, and an automated test covering it exists. Tests were **not re-run** to write this document |
| **Built** | The code does it (checked by reading it). No automated test found, so it is not yet accepted |
| **Fail** | The code does not do it, or does something else. Listed again in section 14 |
| **Check** | Cannot be judged from code. Needs a person, a device or a hosted environment |

Priority in section 14: **P1** blocks the public demo, **P2** fix before calling v1 complete, **P3** can wait.

## Criteria that apply to every feature

(FR-2)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-ALL-1 | A user only reads and changes data of their own building; a company admin only of their own company. The database enforces this even if the application is wrong | Tested |
| AC-ALL-2 | A signed-out visitor who opens a signed-in page is sent to sign in; a wrong role is sent to their account page; an API call gets 401 or 403 | Tested |
| AC-ALL-3 | Every change needs a request from the same site and the per-session token | Tested |
| AC-ALL-4 | A known failure shows a plain message that says what to fix; no internal detail reaches the screen | Tested in part (see AC-ALL-6) |
| AC-ALL-5 | No real email or SMS is sent | Tested |
| AC-ALL-6 | A rejected form keeps what the user typed and names the actual problem | **Fail**: the form is cleared, and some errors read "Something went wrong" |
| AC-ALL-7 | A success or failure message appears only as the result of the user's own action | **Fail**: adding `?ok=...` to an address shows the message |
| AC-ALL-8 | All times are shown in the building's time zone | **Fail**: console pages show UTC, the guard screen shows device time |
| AC-ALL-9 | Every console task can be done on a 390 px phone, including navigation and sign-out | **Fail**: below 820 px the menu and sign-out disappear and the third column of every table is hidden |

## 1. Sign-in, sessions and accounts

*As a user I sign in safely and can end access I no longer trust.* (FR-1, FR-1a, FR-4)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-AUTH-1 | A manager or company admin who gives a correct email and password is asked for a 6-digit emailed code; the code works once, for 10 minutes | Tested |
| AC-AUTH-2 | After 5 wrong tries a code is locked, even for the right value. At most 5 codes per address in 15 minutes | Tested |
| AC-AUTH-3 | A guard signs in only with email, password and a registered device key; no code | Tested |
| AC-AUTH-4 | Wrong password, unknown address, disabled user and missing device all give the same answer | Tested |
| AC-AUTH-5 | After 5 failures in 15 minutes for one email from one network address, further tries from there are refused, including the right password. So are all tries from a network address after 30 failures there, and all tries for an email after 50 from anywhere | Tested |
| AC-AUTH-6 | A session ends after 12 hours; a manager or company admin session also after 30 minutes without use | Tested |
| AC-AUTH-7 | The Account page shows role, building and active sessions; the user can sign out one, or all others | Tested |
| AC-AUTH-8 | Sign out ends the session at once; the Back button does not return to data | Tested (session), Built (Back button) |
| AC-AUTH-9 | "Forgot password" answers the same whether or not the account exists; the link works once for 1 hour; using it ends every session | Tested |
| AC-AUTH-10 | A password is 12 to 128 characters, not the email address and not a common one; both entries must match | Tested |
| AC-AUTH-11 | Sign-in events, success and failure, are written to the audit log without the password | Tested |
| AC-AUTH-12 | A platform admin can create a building and invite its first manager from a screen | **Fail**: not built (known issues 13, 41) |

## 2. People and invitations

*As a building manager I give the right people access.* (FR-1a, FR-1b)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-PPL-1 | The People page lists everyone in the building with email, role, company and status (Invited, Active, Disabled) | Built |
| AC-PPL-2 | A manager invites a guard or company admin; a company admin needs a company. The link works once for 7 days | Tested |
| AC-PPL-3 | Accepting sets the password once and switches on the second step for admins and managers | Tested |
| AC-PPL-4 | Disabling a person ends their sessions at once and cancels any open invitation. A manager cannot disable someone who also belongs to another building, or themselves | Tested |
| AC-PPL-5 | A disabled person can be enabled again, if they had set a password | Built |
| AC-PPL-6 | Choosing "Building manager" in the invite form either works or is not offered | **Fail**: the option is offered, and the database refuses a manager inviting a manager |
| AC-PPL-7 | A manager can change a person's role or company | **Fail**: only disable and invite again (the page says so; FR-1b says "edit memberships") |
| AC-PPL-8 | Nobody can be invited from inside a demo sandbox | Tested |

## 3. Guard devices

*As a manager I control which phones and tablets can work the gate.* (FR-3)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-DEV-1 | Registering a named device (1 to 60 characters) shows its key once; only a keyed hash is stored | Tested |
| AC-DEV-2 | Revoking a device ends its sessions and blocks new sign-ins with it, within 1 minute | Tested |
| AC-DEV-3 | A revoked device's saved plate list is wiped | **Fail**: the list is wiped on sign-out or when another user signs in, not on revocation |
| AC-DEV-4 | Events a revoked device queued offline are held for manager review | **Fail**: not built (known issue 21). They stay on the phone |

## 4. Companies, gates and building settings

*As a manager I set up the building and its rules.* (FR-1b, FR-8, FR-25)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-CO-1 | A manager adds a company with a name (1 to 80 characters) and bay limit (0 to 100000) | Tested |
| AC-CO-2 | A manager changes the bay limit and sets Active or Suspended; the next gate check uses it | Tested |
| AC-CO-3 | The list shows vehicles, number inside and bay limit per company | Built |
| AC-CO-4 | A manager can rename a company | **Fail**: no field on the screen |
| AC-CO-5 | A bay limit of 0 is explained on screen (every registered vehicle counts as over the limit) | **Fail**: no hint |
| AC-GATE-1 | A manager adds and renames gates; names are unique within the building | Tested |
| AC-SET-1 | A manager sets: total bays (0 = not checked), limit behaviour, unknown-vehicle rule, escalate 1 to 30 min, SMS 0 to 30 min, expiry 5 to 120 min, auto close 6 to 48 h | Tested |
| AC-SET-2 | The expiry time must be longer than the escalation time | Tested |
| AC-SET-3 | Every settings change is audited; nobody but the manager can read or change settings | Tested |
| AC-SET-4 | A manager can also set the approval window, pass defaults and retention periods | **Fail**: no fields (known issue 30) |

## 5. Vehicle registry and CSV import

*As a company admin I keep my company's vehicle list right.* (FR-5 to FR-7)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-VEH-1 | Add a vehicle with plate, optional owner (80 characters), type (car, two wheeler, other) and optional valid-until date | Tested |
| AC-VEH-2 | A plate is stored as capitals and digits only, 6 to 12 characters; other alphabets' look-alike letters are refused, not converted | Tested |
| AC-VEH-3 | A plate can be active in one company per building; the refusal does not say which company has it | Tested |
| AC-VEH-4 | A company admin always acts on their own company, whatever the request claims; a suspended company cannot add vehicles (the manager still can) | Tested |
| AC-VEH-5 | Deactivate and reactivate from the list; a deactivated or expired vehicle gets ASK at the gate | Tested |
| AC-VEH-6 | Edit owner, type and valid-until of an existing vehicle | **Fail**: the service can, the screen offers no edit |
| AC-VEH-7 | Search by plate or owner, include inactive, 50 per page | Built |
| AC-VEH-8 | A search containing unusual characters returns "No vehicles match", never an error page | Check: `?q=%00` was reported to crash |
| AC-CSV-1 | Checking a file saves no vehicle and lists ready and rejected rows with line number and reason | Tested |
| AC-CSV-2 | Rejected: bad plate, repeated in file, already registered, unknown type, bad date, owner too long | Tested in part |
| AC-CSV-3 | Confirming saves exactly the checked rows, once, within 60 minutes, by the person who checked | Tested |
| AC-CSV-4 | A plate another company holds is skipped and counted, without naming the company | Tested |
| AC-CSV-5 | Over 1 MB, over 2000 rows, or no `plate` column is refused with a message that says which | Tested (refusal); **Fail** for the missing-column message |
| AC-CSV-6 | A file that follows the column names shown on screen imports every field | **Fail**: the screen says `owner,type`, the importer reads `owner_name,vehicle_type`, so owner is dropped and type is not read |

## 6. Gate: identify and decide

*As a guard I get a clear answer and record what happened in as few taps as possible.* (FR-9 to FR-12, Goal 1)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-GT-1 | After the plate is in the box, a known vehicle is entered in at most 3 taps (Check, Let in) | Tested |
| AC-GT-2 | A blocklisted plate shows **Refused**, even with a pass or approval, and a DENIED event is recorded without any guard action | Tested |
| AC-GT-3 | An approved, unused request inside its window shows **Allowed**; flagged if the building is full | Tested |
| AC-GT-4 | A valid visitor pass shows **Allowed**; flagged if the building is full | Tested |
| AC-GT-5 | A registered, active vehicle under both limits shows **Allowed** | Tested |
| AC-GT-6 | At or over the company limit or building total: "warn" admits and flags, "block" answers **Not allowed in yet** | Tested |
| AC-GT-7 | An inactive vehicle, suspended company or expired registration answers **Not allowed in yet**, with the reason | Tested |
| AC-GT-8 | An unknown plate asks, or is admitted and flagged, according to the building rule; a full building in "block" mode asks | Tested |
| AC-GT-9 | The result shows the plate in large type, the reason in plain words and the company if known | Built |
| AC-GT-10 | The server decides again when the entry is written; the phone cannot force an entry or clear a flag | Tested |
| AC-GT-11 | Two gates taking the last bay at once: exactly one is admitted in "block" mode | Tested |
| AC-GT-12 | A double tap or retry records one event; a vehicle already inside cannot be entered again and is offered Check out | Tested |
| AC-GT-13 | Turn away records the refusal and changes no count | Tested |
| AC-GT-14 | Check out works from the result or from the inside list; an exit with no entry is accepted, flagged and listed for the manager | Tested |
| AC-GT-15 | The screen shows the number inside (of total bays) and the list of vehicles inside, longest first | Built |
| AC-GT-16 | A vehicle inside longer than the auto-close time gets a system exit; no earlier event is altered | Tested |
| AC-GT-17 | A malformed plate shows what is wrong with it | Check: a server error was reported on a long-running dev server |
| AC-GT-18 | A plate that does not look Indian shows a note after the field is left or at 11 characters, and never blocks | Tested |
| AC-GT-19 | More than 120 checks a minute from one tablet are refused with a message | Tested |
| AC-GT-20 | The guard picks the gate once; it is remembered and stored on each event | Built |

## 7. Offline gate

*As a guard with a weak signal I keep working, and nothing that happened is lost.* (FR-13, NFR-4)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-OFF-1 | With no network the screen says so and still opens after a reload | Tested in part |
| AC-OFF-2 | The saved list holds plate and company only, encrypted, and is removed on sign-out | Built |
| AC-OFF-3 | Entries, exits and turn-aways are saved with a "not synced" count and sent in order on reconnect, each once | Tested |
| AC-OFF-4 | An event whose rules changed while offline is recorded as flagged and listed as a sync issue | Tested |
| AC-OFF-5 | An event older than 72 hours is not recorded, is listed, and the guard is told | Tested (server), Built (guard message) |
| AC-OFF-6 | A registered plate offline is marked "may be out of date" | Built |
| AC-OFF-7 | An unknown plate offline never reads as "Allowed"; it says the guard decides and must log it | **Fail**: the headline is "Allowed, flagged", also where the building requires approval |
| AC-OFF-8 | The screen says that blocklist checks and approvals cannot be done offline | **Fail**: a blocklisted plate offline is shown as an unknown one with no warning |
| AC-OFF-9 | A car entered offline is treated as inside before it has synced | **Fail** (known issue 25) |

## 8. Plate reading from a photo

*As a guard I photograph a plate instead of typing it, and stay in charge of the answer.* (FR-26 to FR-28)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-PH-1 | A photo fills the plate box and shows the confidence; nothing is decided until the guard presses Check | Tested |
| AC-PH-2 | No plate found, or reader down or slow (6 s), says so and leaves typing available | Tested |
| AC-PH-3 | Only JPEG, PNG or WebP by content, at most 3 MB and 4 megapixels after the phone shrinks it | Tested |
| AC-PH-4 | The server re-encodes the picture (no location or camera data), stores it encrypted and deletes it after 30 days | Tested |
| AC-PH-5 | What the reader said and what the guard confirmed are both kept | Tested |
| AC-PH-6 | At most 20 photos a minute per user and 120 per building | Tested (per user) |
| AC-PH-7 | In a demo sandbox only the 12 sample photos are read | Tested |
| AC-PH-8 | At least 90% exact reads on easy and medium test images | Met by measurement: 94.5% |
| AC-PH-9 | At least 75% exact on hard images (night, glare, dirt) | **Fail**: 40% |
| AC-PH-10 | 95th percentile reading time under 4 s on demo hardware | **Fail** on a laptop (4.2 to 4.7 s); re-measure when hosted |
| AC-PH-11 | Accuracy on real photos taken by a guard's phone | Check: only synthetic images tested |

## 9. Approval requests

*As a company admin I decide who comes in for us, quickly, from wherever I am.* (FR-14 to FR-18, FR-29, FR-30)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-REQ-1 | From an ASK result the guard picks an active company and an optional purpose (80 characters) and sends the request | Tested |
| AC-REQ-2 | Asking again for the same plate and company while open returns the same request and sends nothing new | Tested; two guards at the same instant can get an error (known issue 34) |
| AC-REQ-3 | No request for a blocklisted plate, a vehicle already inside or a suspended company | Tested |
| AC-REQ-4 | Each company admin gets an inbox message and an email at once, and an SMS after the set delay; a failed email sends the SMS at once; answered requests send nothing further | Tested |
| AC-REQ-5 | Unanswered at the escalation time (5 min): marked escalated and each manager gets their own link. The company can still answer | Tested |
| AC-REQ-6 | Unanswered at the expiry time (30 min): expired, and nothing can answer it | Tested |
| AC-REQ-7 | The company admin or manager approves or declines from Requests; another company's admin and the guard cannot | Tested |
| AC-REQ-8 | The first valid answer wins; a later one is told it was already answered | Tested |
| AC-REQ-9 | The guard sees the answer within 5 seconds without reloading | Tested |
| AC-REQ-10 | The guard can cancel while open; if an answer arrived first, that answer is shown | Tested |
| AC-REQ-11 | The manager can revoke an approval that has not been used | Tested |
| AC-REQ-12 | An approval admits once, within 3 hours, and does not register the vehicle | Tested |
| AC-REQ-13 | The guard's open request survives a page reload | **Fail** (known issue 31) |
| AC-REQ-14 | The Requests page lists open ones first, then the last answered, with status and whether used | Built |
| AC-REQ-15 | The Inbox lists the user's own messages and marks them read | Tested |
| AC-REQ-16 | The manager can see which messages failed or bounced | **Fail**: status is stored, no screen shows it (FR-30) |

## 10. Approval link page (no sign-in)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-LINK-1 | The page shows building, company, plate and purpose only, with Approve and Decline | Tested |
| AC-LINK-2 | Opening it, any number of times, changes nothing; only pressing a button answers | Tested |
| AC-LINK-3 | A link works once; used, expired, answered or altered links say which in plain words | Tested |
| AC-LINK-4 | A success message appears only if this answer was recorded | **Fail**: adding `?done=approved` shows "Approved" while the request is still waiting |
| AC-LINK-5 | Available in English, Hindi and Marathi | Tested (Hindi); **Check**: translations not reviewed |
| AC-LINK-6 | The page is never cached and sends no referrer | Tested |
| AC-LINK-7 | Lookups are limited to 30 an hour per network address | **Fail** (known issue 53) |
| AC-LINK-8 | Usable on a phone with buttons at least 44 px high | Built |

## 11. Visitor passes

*As a company admin I let an expected visitor in without a phone call.* (FR-19 to FR-22)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-PASS-1 | Create with visitor name (required), optional plate, email, phone, duration in hours (default 4) and entries (1 to 50, default 1) | Tested |
| AC-PASS-2 | A pass can start at a chosen future time or span several days | **Fail**: the screen only offers "from now, for N hours" |
| AC-PASS-3 | The result shows the link and 6-digit code; email or phone given means the link is queued to them | Tested |
| AC-PASS-4 | An active pass for the same visitor name and overlapping time is offered instead; a tick box forces a new one | Tested |
| AC-PASS-5 | The list shows status (Active, Used up, Expired, Revoked) and entries used; a company admin sees only their own | Tested |
| AC-PASS-6 | Revoking stops the pass at once | Tested |
| AC-PASS-7 | The visitor page shows name, company, building, plate, validity, entries, QR and code; no QR or code when not yet valid, used, expired or revoked | Tested in part |
| AC-PASS-8 | The guard enters the code with the plate typed; the pass admits, is bound to that plate and counts the entry | Tested |
| AC-PASS-9 | A pass does not work for another plate, another building, a suspended company or outside its window | Tested |
| AC-PASS-10 | The guard can scan the visitor's QR | **Fail**: the guard screen has no scanner; only the code works |
| AC-PASS-11 | Repeated wrong codes are limited | **Fail** (known issue 33) |

## 12. Console: overview, log, blocklist, sync issues

*As a manager I see what is happening now and can account for it later.* (FR-11, FR-23, FR-24, FR-32)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-OVR-1 | Shows inside against total bays, flagged in 24 h, requests waiting and open sync issues | Tested |
| AC-OVR-2 | Shows each company's usage against its limit, and marks full and nearly full | Tested (figures), Built (marking) |
| AC-OVR-3 | "Needs attention" lists vehicles inside over 12 hours, companies over limit and sync issues | Tested in part |
| AC-OVR-4 | Waiting requests counted under "open" attention items are also listed there, with a way to answer | **Fail**: counted, not listed |
| AC-OVR-5 | Shows the last 8 gate events and links to the log | Built |
| AC-OVR-6 | Figures update without a reload | **Fail**: static until reloaded ("Live") |
| AC-LOG-1 | Every entry, exit and refusal, newest first, 50 a page with no repeats or gaps | Tested |
| AC-LOG-2 | Filter by date range, company, decision and flagged only; a company admin sees only their own company | Tested |
| AC-LOG-3 | CSV export uses the same filters, neutralises spreadsheet formulas and is audited | Tested |
| AC-LOG-4 | An export that is cut off at 5000 rows says so | **Fail**: silent |
| AC-BLK-1 | A manager adds a plate with an optional reason (200 characters) and removes it; duplicates refused; both audited | Tested |
| AC-BLK-2 | Only the manager can see the blocklist and its reasons | Tested |
| AC-BLK-3 | A removal asks for confirmation | **Fail**: one click |
| AC-SYNC-1 | Open issues are listed with kind, plate and times; resolving records who and when, once | Tested |
| AC-AUD-1 | The application cannot change or delete audit rows | Tested |
| AC-AUD-2 | Gate events, request changes, passes, sign-ins, devices, settings, blocklist and exports each write an audit row | Tested in part: no test walks the whole FR-32 list |

## 13. Demo, background jobs, data lifetime and operations

*As a recruiter I understand the product in two minutes without an account.* (DEMO-1 to DEMO-9, NFR-1 to NFR-8)

| ID | Criterion | Status |
|----|-----------|--------|
| AC-DEMO-1 | One press gives a private, seeded building and signs the visitor in as guard, after a browser check, in under 10 s | Tested (flow); Check (time when hosted) |
| AC-DEMO-2 | The visitor switches between guard, company admin and manager; the session is replaced each time | Tested |
| AC-DEMO-3 | Every message the building would send is in "Messages sent", with its link | Tested |
| AC-DEMO-4 | The synthetic-data banner is on every page | Built |
| AC-DEMO-5 | At most 3 sandboxes per network address and a global cap with a reserve for invitations; a full demo says so | Tested; per-address limit needs a trusted proxy when hosted |
| AC-DEMO-6 | An unused sandbox goes after 2 h, a used one after 24 h idle, and any after 72 h: photos, then data | Tested |
| AC-DEMO-7 | One sandbox cannot see another's data, or reach a real account | Tested |
| AC-DEMO-8 | A tour page walks through the known car, unknown car and visitor pass | Built |
| AC-DEMO-9 | The docs page **links** to the documentation and test results | **Fail**: it lists file names only |
| AC-DEMO-10 | Public link pages in a sandbox cannot carry text a visitor wrote | Tested; names are restricted rather than generated (known issue 43) |
| AC-DEMO-11 | Three first-time visitors each finish the unknown-car scenario in under 2 minutes without help | Check: nobody has tried (known issue 40) |
| AC-JOB-1 | The worker escalates and expires requests (every 15 s), sends due messages (10 s), auto-closes, deletes old photos and sandboxes, and corrects occupancy counts nightly | Tested |
| AC-JOB-2 | Two workers never send the same message twice | Tested |
| AC-RET-1 | Gate events are deleted after 12 months, visitor contacts after 90 days, message bodies after 30, inactive vehicles after 90, import staging after 1 hour, audit rows after 24 months (doc 03 section 7) | **Fail**: only photos and sandboxes have jobs |
| AC-OPS-1 | `/api/health` reports app, database, worker and reader, and answers 503 when the database is down | Built |
| AC-NFR-1 | Gate decision p95 under 300 ms in the demo environment | Check |
| AC-NFR-2 | Guard and approval pages pass WCAG 2.2 AA checks; touch targets at least 44 px | Tested for serious and critical findings; Check for target sizes and keyboard use |
| AC-NFR-3 | Guard and approval pages are complete in English, Hindi and Marathi | Built; **Check**: no native speaker review |
| AC-NFR-4 | The database has been restored from a backup into an empty database once | Check: not recorded |
| AC-NFR-5 | Hosting runs within the owner's budget | Check: no budget, not hosted |

## 14. Open failures, in order

I would not sign off the public demo until the P1 rows are fixed.

| Priority | Criteria | What the user experiences |
|----------|----------|---------------------------|
| P1 | AC-OFF-7, AC-OFF-8 | The guard is told "Allowed" for a car nobody has approved, or a blocked one, when the signal drops |
| P1 | AC-LINK-4 | A doctored link makes someone believe they approved a vehicle |
| P1 | AC-ALL-9 | A manager on a phone cannot navigate, sign out or see key columns. The company admin is meant to approve from a phone |
| P1 | AC-PPL-6 | A visible option that always fails |
| P1 | AC-CSV-6 | Following the on-screen instruction loses owner and type without any warning |
| P2 | AC-ALL-6, AC-ALL-7, AC-ALL-8 | Lost typing, fake confirmations, times 5.5 hours apart between screens |
| P2 | AC-VEH-6, AC-CO-4, AC-PASS-2, AC-PASS-10, AC-OVR-4, AC-REQ-13 | Everyday tasks that cannot be done, or a QR nobody can scan |
| P2 | AC-RET-1, AC-DEV-3, AC-DEV-4, AC-LINK-7, AC-PASS-11 | Data kept longer than promised; lost or abusable access not fully covered |
| P2 | AC-DEMO-9 | A reviewer cannot open the documents the demo points to |
| P3 | AC-AUTH-12, AC-PPL-7, AC-SET-4, AC-REQ-16, AC-OVR-6, AC-LOG-4, AC-BLK-3, AC-CO-5, AC-OFF-9 | Missing admin conveniences |
| Accept as measured | AC-PH-9, AC-PH-10 | Reading hard photos is weak; typing stays the main path, and the report says so |

## 15. Not in version 1

Real customers, billing, gate hardware, native apps, weekly slot allocation and WhatsApp (PRD section 2, FR-31). The only criterion for these: nothing in the product claims to offer them.
