# 01 · Product Requirements Document

Status: Draft 1 · Owner: project author · Product: GateBay (working name)

## 1. Summary

Office buildings shared by several companies have a fixed number of parking bays and a guard at the gate. Today the guard checks a paper list or phones people. GateBay gives the guard one screen that answers *allow, ask, or deny*, routes unknown vehicles to the right company for approval, and gives building managers a live, auditable view.

## 2. Goals and non-goals

**Goals**
1. A guard completes a known-vehicle entry in at most 3 taps after the plate is available (measured in the end-to-end test by counting interactions).
2. An unknown vehicle gets a decision from the visited company, with automatic escalation, without the guard leaving the gate.
3. Every entry, refusal and approval is recorded with who, when and why, in a log that the application itself cannot edit or delete.
4. Each company sees and manages only its own data. This is proven by automated tests.
5. As a portfolio piece: a public demo anyone can try, safely, with the first scenario completed in under 2 minutes by a first-time visitor, with synthetic data, plus documentation that shows engineering judgement.

**Non-goals (v1):** real customer deployment, billing, gate hardware, native apps, weekly scored slot allocation, WhatsApp.

## 3. Users

| Role | Needs | Main surface |
|------|-------|--------------|
| Guard | Fast, one-handed decisions, works on weak signal | Guard PWA |
| Company admin | Manage own vehicles, bay limit, visitors; decide approvals | Company portal; approval link from email or SMS |
| Building manager | Live occupancy, rules, escalations, reports | Building console |
| Visitor | A pass that works at the gate | Pass page (link, QR, short code) |
| Platform admin (the author) | Create buildings, watch health, reset the demo | Platform console |
| Demo visitor (recruiter, reviewer) | Understand the product in a minute | Demo mode, guided tour |

## 4. Core concepts

- **Hierarchy:** organisation → building → company. A building has gates. Users hold a role within a building or company through a membership.
- **Bay limit:** a per-company cap on vehicles inside. Building setting `quota_mode`: `WARN` (allow and flag) or `BLOCK` (ask for approval).
- **Unknown-vehicle policy:** building setting `unknown_policy`: `REQUIRE_APPROVAL` or `ADMIT_AND_FLAG`.
- **Plate normalisation:** uppercase, strip everything except A to Z and 0 to 9. Near matches are suggestions only and never allow entry by themselves.

## 5. Functional requirements

### 5.1 Identity and tenancy
- **FR-1** Users sign in with email and password. Building managers and company admins complete a second step (six-digit one-time code sent by email, or SMS if the user has a verified phone). Guards sign in with email and password on a registered device and need no second step. Demo users are exempt from the second step (see DEMO-8).
- **FR-1a** Onboarding: a platform admin creates a building and its first building manager (invitation by email link, user sets a password and enrols the second step). Building managers invite company admins and guards the same way. Password reset uses an expiring single-use email link and revokes all sessions.
- **FR-1b** Building managers create and edit companies (name, bay limit, status), gates, and memberships.
- **FR-2** Roles are enforced on the server and again by database row level security (see ADR-004).
- **FR-3** A building manager can register and revoke guard devices (shared gate phones; a device is not tied to one guard). A revoked device is rejected on its next request and signed out within 1 minute; events it queued offline are quarantined for manager review.
- **FR-4** A user can list their sessions, revoke one, or revoke all.

### 5.2 Vehicle registry
- **FR-5** A company admin adds, edits, deactivates and expires vehicles. Fields: plate, owner name, type (car, two-wheeler, other), active flag, valid-until date.
- **FR-6** CSV import runs as a dry run first and shows rows accepted, rejected and duplicate, with reasons. Nothing is saved until confirmed.
- **FR-7** A plate can be active in only one company within a building at a time.
- **FR-8** A company has a bay limit and the building has a total bay count. The console shows usage as inside / limit for each company and for the building.

### 5.3 Gate and decision
- **FR-9** The guard identifies a vehicle by typing a plate, uploading or capturing an image, or scanning a visitor QR / entering a six-digit code.
- **FR-10** The server returns one result with a reason code, evaluated in this fixed order (first match wins):
  1. Plate on the building blocklist → DENY (`BLOCKLISTED`). A blocklist entry overrides everything below, including approvals and passes.
  2. An approved access request exists for this plate, is unused and before `admit_until` → ALLOW (`APPROVED_REQUEST`). Flagged if the building total is full; never blocked, because a person already decided.
  3. A visitor pass matches (ACTIVE, inside its window, entries left, company ACTIVE, plate equal or still unbound) → ALLOW (`PASS_VALID`). Flagged if the building total is full. A pass of a suspended company does not match.
  4. The plate is registered in the building:
     - company SUSPENDED or vehicle inactive → ASK (`REG_INACTIVE`); past valid-until → ASK (`REG_EXPIRED`);
     - otherwise check company limit and building total. Both under → ALLOW (`REG_ACTIVE_OK`). Either at or over: `WARN` → ALLOW flagged (`REG_OVER_LIMIT_WARN`); `BLOCK` → ASK (`REG_OVER_LIMIT_ASK`).
  5. Unknown plate: `REQUIRE_APPROVAL` → ASK (`UNKNOWN_ASK`); `ADMIT_AND_FLAG` → ALLOW flagged (`UNKNOWN_FLAG`), also subject to the building total in `BLOCK` mode (then ASK).
  - What counts: the company limit counts registered vehicles of that company that are inside. The building total counts every vehicle inside (registered, visitors, approved, flagged). Visitors and approved vehicles therefore never use a company's bays but do use the building's.
  - The lookup input is plate, plus an optional pass token or code, plus an optional request id. The company is derived from the vehicle, pass or request; for an unknown plate the guard picks the visited company only when creating the request.
  - The server **recomputes this decision when a gate event is written** (FR-10a); the lookup result shown to the guard is advisory.
- **FR-10a** `POST /gate/events` re-evaluates the rules inside the event transaction, locks the company's occupancy row, and rejects an event whose claimed basis is not valid at that moment. The `flagged` value is set by the server. Two gates racing for the last bay cannot both be admitted.
- **FR-11** The guard can always choose to refuse entry; the refusal is logged as `TURNED_AWAY` with a reason. A blocklist hit is logged by the server as `DENIED` without waiting for the guard.
- **FR-12** Check-in and check-out are recorded as gate events. A job inserts a system `OUT` event with result `AUTO_CLOSED` for vehicles inside longer than the building's `auto_close_hours`. Events are never updated.
- **FR-13** Offline policy. If the network is down the guard app:
  - keeps an encrypted local cache of the active vehicle list (plate and company only, no owner names) for the current building, wiped on sign-out and when the device is revoked;
  - shows the last known decision, marked "offline, may be out of date"; unknown plates default to "log manually and let the guard decide"; ASK flows and blocklist changes cannot complete offline and the screen says so;
  - queues events with client UUIDs and shows a "not synced" count;
  - on reconnect syncs in order. The server re-evaluates each event (FR-10a); events whose basis is no longer valid are accepted as flagged events, not rejected, so the physical reality is recorded. Conflict types shown to the manager: duplicate IN for a vehicle already inside, OUT without IN, event older than 72 hours (rejected and listed), event from a revoked device (quarantined).

### 5.4 Approvals
- **FR-14** An ASK result lets the guard pick the visited company and a purpose, creating an access request.
- **FR-15** The company admins of the visited company are notified: web console inbox and email at once, SMS after the building's `sms_after_minutes` with no answer (default 2), or immediately if email fails. Each message contains a personal link (one `approval_token` per recipient). Opening the page never changes state; only the confirmed Approve or Decline POST uses the token. Link scanners that open the URL therefore cannot consume it.
- **FR-16** Request states: `PENDING`, `ESCALATED`, `APPROVED`, `DECLINED`, `EXPIRED`, `CANCELLED`, `REVOKED`. Company admins (and the building manager at any time) can answer a `PENDING` request. At `deadline_at` (default 5 minutes) the worker sets `ESCALATED` and also notifies the building manager; company admins can still answer. At `hard_deadline_at` (default 30 minutes) an unanswered request becomes `EXPIRED`. The guard can cancel while `PENDING` or `ESCALATED` (`CANCELLED`). A building manager can reverse an `APPROVED` request that has not been used (`REVOKED`). The first valid answer wins; later answers get a clear "already answered" page.
- **FR-17** The guard sees the answer within 5 seconds of it being given (live update with polling fallback).
- **FR-18** An approval admits the vehicle once, within a validity window (default 3 hours). It does not add the vehicle to the registry. A second entry needs a new request.

### 5.5 Visitor passes
- **FR-19** A company admin creates a pass: visitor name, optional phone and email (used to deliver the pass by email or SMS), plate (optional for walk-ins), time window, entries allowed (default 1).
- **FR-20** The pass page shows a QR and a six-digit code. The pass works only inside its window, for its company, and for its plate. A pass created without a plate is bound to the plate the guard confirms at first use.
- **FR-21** Passes can be revoked. A used pass cannot be used again for another plate.
- **FR-22** Before creating a pass the system searches for an existing pass for the same visitor and day and offers to reuse it.

### 5.6 Building console and reports
- **FR-23** Live view: vehicles inside, usage per company against limit, requests waiting, overstays.
- **FR-24** Gate log with filters by date, company and result, and CSV export.
- **FR-25** Building settings: `total_bays`, `quota_mode`, `unknown_policy`, escalation, SMS delay and hard timeout, `auto_close_hours`, pass defaults, and the retention settings in doc 03 section 7.

### 5.7 Plate reading
- **FR-26** The guard can submit an image. A reader returns plate text and a confidence. The guard must confirm or edit the text before any decision runs.
- **FR-27** The reader sits behind an interface so engines can be swapped without changing the rest of the system.
- **FR-28** Images are stored encrypted for a limited time (default 30 days, demo 7 days but never longer than the sandbox lives) and then deleted automatically. The server decodes and re-encodes every image, which also strips metadata; client-side resizing is a convenience only.

### 5.8 Notifications
- **FR-29** All messages go through one notification service with channel adapters. Channels, in default order: web console inbox, email, SMS.
- **FR-30** Delivery status is stored per message. A hard failure (rejected address, provider error) triggers the next channel immediately; a missing answer triggers SMS after the delay in FR-15. The building manager can see failures and bounces.
- **FR-31** Optional add-on (not in v1 build): a WhatsApp adapter that implements the same interface. Nothing else in the system may depend on it.

### 5.9 Audit
- **FR-32** Audit rows are written for: every gate event, access request transition, pass creation and revocation, login success and failure, second-step result, session and device revocation, setting and membership changes, blocklist changes, data exports, retention deletions, and platform support access. Plain lookups that write no event are not audited. The application database roles cannot update or delete audit rows (doc 03 section 3.5).

## 6. Demo mode requirements

- **DEMO-1** A visitor completes a small interaction (press and hold, or a proof-of-work check) and then gets a private sandbox in under 10 seconds including cold start, seeded with synthetic data, with a role switcher (guard, company admin, building manager).
- **DEMO-2** Sandboxes expire after 24 hours of inactivity or 72 hours total and are deleted with all their data.
- **DEMO-3** The public demo never sends real email or SMS. Messages appear in an in-app "outbox viewer". Real providers are enabled only by configuration in a private deployment.
- **DEMO-4** Visible banner: "Demo with synthetic data. Do not enter real personal data."
- **DEMO-5** Abuse limits: at most 3 active sandboxes per IP, request rate limits, image upload size limit, and a global cap on total sandboxes so the hosting bill cannot run away.
- **DEMO-6** A guided tour walks through the three key scenarios (known car, unknown car with approval, visitor pass).
- **DEMO-7** A read-only "Architecture and docs" page links the documentation and the test results.
- **DEMO-8** Demo users are marked by `sandbox_id`; they are exempt from the second step and device registration, role switching is done by the server from the session's own sandbox (never from an id in the request path), and the session is rotated on every switch. Platform admin accounts can never be reached from a sandbox session.
- **DEMO-9** Public pages (`/r/…`, `/p/…`) in demo mode show only fixed-list text (purpose from a preset list, visitor first name from a generated name), so the demo domain cannot host attacker-written text.

## 7. Non-functional requirements

| ID | Requirement | Target (to measure) |
|----|-------------|---------------------|
| NFR-1 | Decision API latency, excluding image reading | p95 under 300 ms in the demo environment |
| NFR-2 | Image reading latency | p95 under 4 s on demo hardware (**Verify** after choosing engine) |
| NFR-3 | Availability of the demo | Best effort. Cold start under 10 s. Health page shows status |
| NFR-4 | Guard app works offline for check-in and check-out | Verified by an automated offline test |
| NFR-5 | Accessibility | WCAG 2.2 AA checks on guard and approval pages; touch targets at least 44 px |
| NFR-6 | Languages | UI strings externalised from day one; English, Hindi, Marathi shipped for guard and approval pages |
| NFR-7 | Recovery | Database restore tested into a clean database at least once before the demo goes public |
| NFR-8 | Cost | Total hosting at or below a budget the owner sets in ADR-009 |

## 8. Success measures (portfolio)

- Public demo link works, and a first-time visitor completes the unknown-car scenario without help in under 2 minutes (test with 3 people).
- Automated tests: tenant isolation, decision engine (every rule and boundary), approval state machine, audit immutability.
- Security checklist in doc 05 fully ticked or each gap written down with a reason. Every requirement maps to at least one test in the traceability matrix (doc 07 section 6).
- README, architecture diagram, ERD, decision log and a short demo video or GIF are in the repository.

## 9. Assumptions and open questions

| # | Item | Status |
|---|------|--------|
| A1 | Plate formats are Indian (state series and BH series). Other countries are out of scope | Assumed |
| A2 | Demo traffic is low. A single small server is enough | **Verify** during load test |
| A3 | A plate-reading engine meeting the demo bar is available under an open licence | **Verify** in Stage 4 (ADR-007) |
| A4 | SMS delivery in India for a real deployment needs sender and template registration | **Verify** before any real SMS; not needed for demo |
| Q1 | Final product name and domain | Open, owner decides |
| Q2 | Hosting provider and monthly budget | Open, see ADR-009 |
| Q3 | Whether to open-source the repository | Open, see doc 09 |
