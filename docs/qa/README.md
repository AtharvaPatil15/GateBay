# GateBay QA pack

Test plan, detailed cases in Zephyr Scale layout, and end-to-end scenarios. Written from the PRD, the threat model, the known issues and the code. **The scripted cases have not been executed as written**; every case starts as Not Run. Some findings were reproduced in exploratory sessions.

## Files

| File | Use |
|------|-----|
| `GateBay-zephyr-import.csv` | Import into Zephyr Scale (one row per step) |
| `GateBay-test-cases.xlsx` | Spreadsheet for manual execution, with Actual result, Status, Tester, Date and Defect columns |
| `GateBay-test-cases.md` | Readable copy |
| `test-scenarios.md` | End-to-end journeys |
| `exploratory-testing.md`, `exploratory-findings.md` | Session charters, and what the first sessions found |
| `traceability.md` | Requirement to case mapping and counts |
| `source/*.txt` + `build.py` | Edit here, then run `python docs/qa/build.py` and `npx prettier --write docs/qa` |

## Import into Zephyr Scale

Test Cases, then Import, then CSV. Map `Name`, `Objective`, `Precondition`, `Folder`, `Priority`, `Status`, `Component`, `Labels`, `Coverage`, and the three `Test Script (Step-by-Step)` columns. Zephyr assigns its own keys; the id in each name (for example `DEC-009`) stays searchable. Column mapping has not been tried against a live Zephyr instance.

## Scope

In scope: everything built in Stages 1 to 4 (sign-in, roles and isolation, guard gate, offline, approvals, passes, notifications, vehicles, building console, settings, plate reading, worker, audit, web security). Stage 5 to 7 cases are included with the label `planned`. All cases import as `Draft` until someone reviews them.

## Environment and test data

- `npm run db:up`, `npm run db:migrate`, `npm run dev`, `npm run worker` (needed for escalation, expiry, messages, auto-close, retention), `npm run reader` (photo cases).
- Accounts and the guard device key: `.local/credentials.txt` (synthetic, never commit). One-time codes, invite and reset links: the dev console or `/dev/outbox`. Approval links: `notification.body_rendered` in the local database.
- Seed: 5 companies with bay limits 20, 12, 8, 6, 10 (the last one suspended), 2 gates, 120 total bays, about 60 vehicles. Nothing is inside at the start.
- Aliases used in cases: `REG-A` an active registered plate of company A (pick from Vehicles); `REG-E` one of the suspended company; `UNK1` an unregistered plate such as `MH12ZZ1234`; `BLK` a blocklisted plate; `VIS1`, `VIS2` visitor plates.
- To test limits quickly, lower a company's bay limit or the building total instead of adding many vehicles. Restore settings after each case.
- Time-based cases (expiry, overstay, auto-close) may move timestamps in the local database. Never do that outside a local test database.

## Priorities and cycles

| Cycle | When | Content |
|-------|------|---------|
| Smoke | Every build | Label `smoke` |
| Regression | Before a stage is closed | All High and Normal, not `planned` |
| Security | Stage 6 and before release | Labels `security`, `token`, `csrf`, `rate-limit`, `upload` |
| Exploratory | Each stage | Guard screen on a real phone, photos, odd inputs, back button, two tabs |

Labels `gap` mean the behaviour is known to be missing; `defect-suspect` means reading the code suggests a bug that has not been reproduced.

## Entry and exit

Start when lint, typecheck, `npm test` and `npm run e2e` pass and the seeded stack starts. Exit when all High cases are executed, no open critical or high defect remains, and every failed or skipped case has a defect or a written reason.

Defect severity: S1 data crosses companies, audit can be changed, or wrong admit or deny; S2 a main journey is blocked; S3 wrong behaviour with a workaround; S4 cosmetic. Record defects in `docs/known-issues.md` or your tracker, with steps, expected, actual and evidence.

## Existing automated coverage

Unit and service tests live under `apps/web/test`, `packages/*/test`; browser tests under `e2e` (guard entries with offline, approvals by link, escalation and expiry, race, photo). They reduce risk but do not replace running these cases by hand.

## Suspected defects from writing these cases

Found by reading code. See `exploratory-findings.md` for those since reproduced (APR-011, LOG-003, INV-003, CSV-004, OVR-002):

| Case | Finding |
|------|---------|
| APR-011 | `/r/<token>?done=approved` appears to show the success message without approving |
| LOG-003 | The log filters days in India time but prints times in UTC |
| OVR-002 | Overview still says "approvals arrive in the next release" |
| CSV-004 | A missing plate column appears to show only "Something went wrong" |
| INV-003 | Inviting an email that already exists appears to show only "Something went wrong" |
| INV-007 | A password equal to the account email appears to be accepted on invite and reset |
| SES-007 | Admin sessions last 12 hours; doc 05 asks for a 30 minute idle timeout |
