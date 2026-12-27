# 10 · Decision log

Format: context, options, decision, consequences. Status `Accepted` means it is the working default; the owner can change any of them, and a change is recorded as a new entry that supersedes the old one.

| ADR | Title | Status |
|-----|-------|--------|
| 001 | Build a new product, not an extension of the team repository | Accepted |
| 002 | Modular monolith with a separate worker | Accepted |
| 003 | Stack: Next.js, TypeScript, PostgreSQL, Prisma | Accepted |
| 004 | Tenant isolation with PostgreSQL row level security | Accepted |
| 005 | Notification channels: web inbox, email, SMS; WhatsApp optional add-on | Accepted |
| 006 | Approval by single-use link plus inbox, with timeout and escalation | Accepted |
| 007 | Plate reading behind an interface; open-source engine first | Accepted |
| 008 | Synthetic data only; per-visitor demo sandboxes | Accepted |
| 009 | Hosting: one small always-on container host plus managed Postgres | Proposed (owner sets budget) |
| 010 | Sessions: httpOnly cookies, not tokens in browser storage | Accepted |
| 011 | Offline guard app with idempotent event sync | Accepted |
| 012 | Weekly scored slot allocation is out of scope for v1 | Accepted |
| 016 | Stage 2 plan corrections: occupancy counters, gate writes by definer function, offline key, scope | Accepted |
| 017 | Stage 3 plan corrections: requests, passes, notifications | Accepted |
| 018 | Stage 4 plate reading: engine, pipeline, accuracy result (easy and medium bar met, hard bar not met) | Accepted |
| 019 | Stage 5 demo mode: sandboxes, entry check, role switch, expiry | Accepted |

---

## ADR-001 · Build a new product, not an extension of the team repository
**Context.** A prior team project (parking reservation) exists. It was built by a group. The goal now is a separately named personal portfolio product with better security, experience and capability.
**Options.** (a) Fork and extend. (b) New repository, reuse ideas only. (c) New repository, copy selected code.
**Decision.** (b). Ideas and lessons are reused; code and seed data are not copied. The owner has stated that teammates raise no objection; the owner should still keep that agreement in writing and check any employer or internship IP clause. This is not legal advice.
**Consequences.** More work than a fork, but a clean history, a clear ownership story, and freedom to change the architecture.

## ADR-002 · Modular monolith with a separate worker
**Context.** One developer, one product, need for timers that run without user traffic.
**Options.** Microservices; serverless functions only; one app plus worker.
**Decision.** One web application with clear internal modules, plus one worker process, plus one small reader service (because it uses a different language runtime and needs resource limits).
**Consequences.** Simple to deploy and explain. Module boundaries are enforced by lint rules (no imports across forbidden edges) so it can be split later.

## ADR-003 · Stack: Next.js, TypeScript, PostgreSQL, Prisma
**Context.** Need PWA, server-rendered pages, API, strong typing, and tight AI-assisted development support.
**Options.** Express plus React (as in the team project); Next.js; Django; Rails.
**Decision.** Next.js with TypeScript for UI and API routes; PostgreSQL; Prisma for migrations and queries, with raw SQL for RLS policies and the few queries Prisma cannot express.
**Consequences.** One codebase for guard, portals and API. Prisma does not manage RLS, so policies live in hand-written migration files with their own tests. `SET LOCAL` cannot take bind parameters, so every database call goes through one Prisma client extension that opens an interactive transaction and calls `set_config(name, value, true)` with bound parameters; the bare client is banned by a lint rule and a CI test fails on any query without context. A Stage 0 spike proves this. **Fallback decided now:** if the spike fails, use a thin query layer (for example Kysely or plain `pg`) for tenant queries and keep Prisma for migrations only. Nonce-based CSP forces dynamic rendering of pages (accepted cost).

## ADR-004 · Tenant isolation with PostgreSQL row level security
**Context.** The core promise is that companies cannot see each other's data. Application-level checks alone fail silently when one is forgotten.
**Options.** Application checks only; schema per tenant; database per tenant; row level security.
**Decision.** Row level security keyed by building and company, with a non-owner application role and `FORCE ROW LEVEL SECURITY`. Application checks remain as the first layer.
**Consequences.** Defence in depth and a strong portfolio story. Cost: every request runs in a transaction that sets session variables; poolers must run in transaction mode. Work that has no tenant context (login, token pages, sandbox creation, worker jobs) uses fixed SECURITY DEFINER functions and a separate `app_worker` role, specified in doc 03 section 3. A generated test matrix is mandatory.

## ADR-005 · Notification channels: web inbox, email, SMS; WhatsApp optional
**Context.** The owner decided communications must use SMS, email or the web console, with WhatsApp only as an add-on if ever needed.
**Options.** WhatsApp first; SMS first; email first; inbox plus email plus SMS.
**Decision.** Notification service with adapters. Default plan per building: inbox and email immediately; SMS after a configurable delay with no answer (default 2 minutes) or on hard failure. WhatsApp and web push are optional adapters, not in v1.
**Consequences.** No dependency on third-party business verification or template approval. Email is cheap but may be read late, so the approval request also appears in the console inbox and the escalation timer does not depend on the email being read. SMS in India has sender and template registration rules: **Verify** before any real use. In the demo none of these send real messages.

## ADR-006 · Approval by single-use link plus inbox, with timeout and escalation
**Context.** Admins must answer fast without a heavy login.
**Options.** Login-only; link-only; link plus inbox.
**Decision.** Each recipient gets a personal random 256-bit link stored as a hash in `approval_token`. Opening the page (GET) never changes state; only a confirmed POST uses the token, in the same conditional update that changes the request state, so link scanners cannot burn it. The request also appears in the console inbox. After 5 minutes it escalates to the building manager; after 30 minutes it expires. The first valid answer wins.
**Consequences.** A forwarded link can be used by someone else, so the decision records channel and IP hash, links expire with the request, and the building manager can reverse an unused approval (`REVOKED`). Risk accepted and documented (T3).

## ADR-007 · Plate reading behind an interface; open-source engine first
**Context.** Photo capture is a differentiator, but accuracy on real plates in India is uncertain and no benchmark on guard-phone photos was found.
**Options.** Cloud API only; open-source engine; no photos in v1.
**Decision.** Define `PlateReader` with `read(image) → candidates[{text, confidence}]`. Implement one open-source engine first (candidate: fast-alpr, **Verify** licence, model licences and current Indian-plate support). Keep a cloud engine stub. The guard always confirms.
**Consequences.** Accuracy is measured on synthetic labelled images against a bar set in advance (doc 07) and reported honestly. If the bar is missed, typed entry stays primary.

## ADR-008 · Synthetic data only; per-visitor demo sandboxes
**Context.** The product is a public portfolio demo. Real data is unnecessary and risky.
**Options.** Single shared demo building; per-visitor sandbox; sign-up accounts.
**Decision.** Each visitor gets an isolated sandbox seeded with deterministic synthetic data, with expiry and caps.
**Consequences.** Visitors cannot disturb each other and the demo always starts in a known state. Needs a sandbox manager, a cleanup job that removes storage objects before rows, abuse limits and a reserved invitation pool (doc 05, PRD DEMO-5). Row level security is reused for sandbox isolation. The audit log has no foreign keys so cascades never reach it (doc 03 section 3.5).

## ADR-009 · Hosting: one small always-on container host plus managed Postgres
**Context.** The worker must run continuously. Free tiers often sleep. The owner has not set a budget.
**Options.** All-in-one serverless platform; free tiers that sleep; small always-on containers; self-managed server.
**Decision (proposed).** Containers for web, worker and reader on one provider with an always-on plan, managed PostgreSQL with backups, private object storage. Provider and region are chosen in Stage 0 after **verifying** current prices and limits.
**Consequences.** Small monthly cost. If the owner insists on zero cost, the fallback is a sleeping host with lazy timeout processing on each request, which weakens escalation and must be stated in the README.

## ADR-010 · Sessions: httpOnly cookies, not tokens in browser storage
**Context.** The team project kept tokens in `sessionStorage`, which any injected script can read.
**Decision.** Server-side sessions identified by an opaque random id in a `__Host-` cookie that is httpOnly, Secure and SameSite=Lax, plus CSRF tokens.
**Consequences.** Stronger against script theft. Requires CSRF handling and same-site hosting of UI and API (satisfied by the single-app design).

## ADR-011 · Offline guard app with idempotent event sync
**Context.** Gates and basements have weak signal.
**Decision.** The guard PWA queues events in IndexedDB with client-generated UUIDs and sequence numbers; the server dedupes on UUID; events older than 72 hours are rejected and flagged.
**Consequences.** Two guards can create conflicting offline events (same plate in twice). Conflicts are shown in the console and never silently merged.

## ADR-012 · Weekly scored slot allocation is out of scope for v1
**Context.** The team project had a weekly scored allocation (distance and carpool). The new product's core is gate control.
**Decision.** Leave it out. Bay limits per company are enforced instead.
**Consequences.** Smaller scope. Could be an add-on later (Stage 8) using the same registry.

## ADR-013 · Stage 0 build choices: npm workspaces, TypeScript 5.9, `packages/db`, Prisma 7, local port 5433
**Context.** Stage 0 needed concrete tooling that the plan left open, and a few facts differ from the plan's assumptions.
**Decisions.**
- npm workspaces, not pnpm (npm already installed; nothing in the plan needs pnpm).
- TypeScript pinned to 5.9.x because `typescript-eslint` does not support 6.1 or later yet. Revisit when it does.
- The tenant-scoped Prisma wrapper lives in a new package `packages/db` (`@gatebay/db`), next to `db/` (migrations, policies, roles). The web app and the worker both import it; only this package may import `@prisma/client` (ESLint `no-restricted-imports`, checked by a deliberate bad import in Stage 0).
- Prisma 7.10 with the `pg` driver adapter and `engineType = "client"`. Generated client goes to `db/generated` (git-ignored, produced by `npm run db:generate`).
- `overrides: { effect: ^3.22.6 }` in the root `package.json`. The Prisma CLI depends on `effect`, which had a high-severity ReDoS advisory (GHSA-7589-6fvf-x4pw) up to 3.22.0. Dev-time tooling only, but CI runs `npm audit --audit-level=high`. Remove the override when Prisma ships a fixed dependency.
- Local Postgres from `docker compose` is published on host port **5433** so it does not collide with a system Postgres on 5432.
**Spike result (ADR-003 and ADR-004).** The Prisma client extension that wraps each operation in a transaction with `set_config(..., true)` works: an unset or empty context returns zero rows, contexts do not leak across a pool of two connections under 60 interleaved calls, cross-building writes are rejected by `WITH CHECK`, and the app role is neither superuser nor `BYPASSRLS` nor the table owner. Turning RLS off makes 6 of the 7 tests fail, so the tests are not vacuous. The ADR-003 fallback is not needed.
**Consequences.** `docs/09` section 4 gains `packages/db`. Stage 1 replaces the spike table and migration.

## ADR-014 · Stage 1 schema: how doc 03 was turned into SQL, and three additions
**Context.** Doc 03 is the contract. Turning it into migrations raised a few points it did not settle.
**Decisions.**
- **SQL first.** The schema lives in `db/migrations/*.sql` (policies, partial indexes, check constraints and definer functions cannot be written in Prisma). `db/schema.prisma` is pulled from the database for typed access, then edited by hand in three places: `password_hash` is `@ignore`d so the typed client can never select it, and two convenience relations Prisma mis-reads as one-to-one (`company_occupancy`→`company`, `gate_event`→`access_request`) are removed. The database constraints are unchanged.
- **Composite foreign keys keep tenants from mixing.** Every child that carries both `building_id` and a parent id (vehicle, visitor pass, access request, gate event, notification, and so on) references the parent by `(id, building_id)`. A row cannot point at another building's company even if a policy were wrong. Where the parent is optional, `ON DELETE SET NULL (column)` nulls only that column.
- **Roles.** `app_definer` has no login and is subject to RLS through explicit read policies (it is not `BYPASSRLS`). `app_worker` is the only `BYPASSRLS` role, and column grants still hide password hashes from it (this resolves the doc 03 tension between "bypass" and "cannot read hashes"). `audit_retention` deletes only rows its policy shows: older than 24 months, or belonging to a building that no longer exists for over a day (sandbox cleanup). `support_ro` exists with no privileges until the Stage 6 views.
- **Append-only audit log in depth.** No update or delete privilege for the app roles, plus triggers that raise on update, delete and truncate for everyone except the retention role's delete. A superuser is stopped too.
- **Password and second-factor writes go through definer functions** (added with the auth work); `app_rw` has no column privilege on `password_hash` or `mfa_enabled`.
**Additions beyond doc 03** (each flagged, none changes an existing rule):
1. Table `auth_token` for invitations and password reset (doc 04 has the endpoints, doc 03 had no table).
2. Definer functions `resolve_session`, `resolve_device`, `resolve_auth_token`. Doc 03 listed four paths; a session cookie and a device key must also be resolved before any context exists.
3. `user_status` values `INVITED`, `ACTIVE`, `DISABLED` (doc 03 named the column but not the values), and `password_hash` is nullable so an invited user exists before choosing a password.
**Consequences.** The isolation matrix (`packages/db/test/isolation-matrix.test.ts`) lists the rows each of 8 request contexts may see in every one of the 22 tables, and fails when a policy widens. It was checked by deliberately breaking two policies. `docs/known-issues.md` records the doc points above.

## ADR-015 · Stage 1 hardening: identity writes by definer function, split policies, session second-step flag, separate test database
**Context.** Reviews of the Stage 1 schema and auth code found paths where a web-role query could widen its own access (role changes, token inserts, session rewrites, one policy letting a delete through).
**Decisions.**
- **Identity and token rows are written only by SECURITY DEFINER functions** that check the caller: `invite_user`, `accept_invitation`, `create_password_reset`, `reset_password`, `set_user_status`, `revoke_device`, `otp_attempt`. `app_rw` has no insert, update or delete on `user`, `auth_token`, `approval_token`, and no insert on `membership`. A building manager keeps delete on membership and update of its `company_id`, inside their own building (known issue 16). Roles on a membership cannot change after creation (disable and re-invite).
- **Policies are split by command and role.** One `ALL` policy let `USING` decide deletes while the role check sat only in `WITH CHECK`. Deletes are revoked wherever the product does not need them; updates are limited to named columns.
- **Sessions record `mfa_passed`.** `app_rw` may only change `active_building_id` and `revoked_at` on a session. Moving into a manager or admin role needs `mfa_passed` (demo-sandbox users are exempt, as at sign-in). Device sessions are pinned to the guard role and cannot switch building; a person holding any privileged role cannot sign in with a device key.
- **Sign-in attempts are counted before the slow password check** (5 per address, 30 per IP per 15 minutes) and refunded on success, so parallel guesses cannot slip under the limit. The counter is in memory until Stage 5 moves it into the database.
- **Tests run against `gatebay_test`**, created and migrated by `npm test`'s pretest step, so a seeded development database is never touched.
- **Web actions are Next server actions.** Next checks the request origin; each signed-in action also checks an HMAC token tied to the session. Session cookie: httpOnly, SameSite=Lax, secure in production.
**Consequences.** Migrations 2 to 5 of Stage 1 implement this. Visitor pass, access request and approval token transitions get their definer functions in Stage 3.

**Addendum (Sonnet review of Stage 1, migration `20261227000000`).**
- `app_rw` may append audit rows only as `USER` or `DEVICE`, with `actor_id` equal to the signed-in user and the building of the request. `SYSTEM` rows come from the worker. Before, any request could forge any actor.
- A pending invitation can be cancelled (`set_user_status` accepts `INVITED` to `DISABLED` and uses up open links).
- Sign-in codes are limited to 5 challenges per address per 15 minutes whatever the password result; a guard without a device key gets the same answer as a wrong password; plates are checked for look-alike characters before upper-casing; the web app sends frame, nosniff and referrer headers; the development server listens on 127.0.0.1 only and gets no superuser connection string.
- **Design limit, stated plainly:** the tenant context (`app.role`, `app.user_id`) is set by the web process itself, and the definer functions trust it. If the web process were fully subverted (for example by SQL injection through raw SQL), it could claim any role. The defences are no raw SQL with user input, the isolation tests, and Stage 6 review. A signed context is a possible later hardening.


## ADR-016 · Stage 2 plan corrections
**Context.** Before starting Stage 2, the plan was checked against the Stage 1 schema and the PRD. Several things in the plan could not work as written.
**Findings and decisions.**
1. **The web role cannot do what the gate flow needs.** Doc 03 and doc 04 say the gate event locks and updates the company occupancy row. Stage 1 gave the web role no `UPDATE` on `company_occupancy` (and `SELECT ... FOR UPDATE` needs it) but a plain `INSERT` on `gate_event`, so a guard session could write any `flagged` or `result`. **Decision:** two definer functions. `gate_begin(...)` takes the locks and returns the counters. The web process runs the decision engine. `gate_commit(...)` checks the claimed basis in SQL (request approved, unused and before `admit_until`; pass active, in window, entries left; vehicle exists), writes the event, updates both counters and marks the request used. It can raise `flagged` when a counter is over its limit, never clear it. `INSERT` on `gate_event` is revoked from `app_rw`. Idempotent on `client_event_id`.
2. **No building counter, and the company counter cannot cover every vehicle** (known issue 4). The building total counts visitors, approved and flagged vehicles, which have no registered company. **Decision:** table `building_occupancy(inside_total)`. Lock order is building row first, then company row, so two gates cannot deadlock. `gate_event.counted_company_id` records which company counter an IN used, so the matching OUT subtracts from the same one. "Inside" means the latest allowed IN for a plate has no later OUT.
3. **Schema gaps for events the PRD requires.** Reason codes lack an exit and an auto-close. Quarantined, too-old and conflicting offline events have nowhere to live. **Decision:** reason codes `EXIT` and `AUTO_CLOSE`; table `gate_sync_issue` (kind `TOO_OLD`, `REVOKED_DEVICE`, `DUPLICATE_IN`, `OUT_WITHOUT_IN`, raw payload, `resolved_at`) for the manager review list. Events that cannot be admitted are not written to `gate_event`.
4. **The decision engine runs on IN only.** An OUT is always accepted and recorded (a blocklisted or unknown car must be able to leave). OUT without a prior IN is recorded and listed as `OUT_WITHOUT_IN`.
5. **Zero limits.** `total_bays = 0` means not configured and is not enforced; `bay_limit = 0` means the company has no bays. Both are the literal reading of the columns, written down so the tests pin them.
6. **The offline cache cannot be keyed from the session.** The cookie is httpOnly (ADR-010), so page code cannot derive a key from it. **Decision:** a non-extractable WebCrypto key held in IndexedDB. This stops casual copying of the cache, not script running on the same origin; the cache holds plates and company names only. Wiped on sign-out and on revocation, as before.
7. **Module cycle** (known issue 7). **Decision:** gate reads requests; requests never imports gate. Marking a request used happens inside `gate_commit`. The lint rule for forbidden import edges gets this edge.
8. **Stage 2 had no way to exercise its own rules.** The blocklist, gates, building settings and sync-issue review had no stage. They are added to Stage 2. Passes and approvals stay in Stage 3, so in Stage 2 an ASK result ends in "turn away" and the console shows no waiting requests.
9. **Missing jobs.** The auto-close job and nightly occupancy recompute (FR-12, doc 07) had no stage. They go into Stage 2 as a minimal worker.
10. **Known issue 19.** A company admin cannot add vehicles while the company is suspended; a manager can. The `plate_in_use` message names no company and stays, because FR-7 needs the answer.
11. **Tooling.** Playwright and the Vitest coverage plugin become dev dependencies; the 100% branch gate applies to `packages/decision` only. Guard strings use a small typed catalog (en, hi, mr) with Noto Sans Devanagari self-hosted.
**Consequences.** Roadmap Stage 2 and doc 02 are updated. Known issues 4, 7, 16 and 19 are updated. The owner can overturn any point; points 1 to 3 change the schema, so they are the ones to check.

**Addendum (migrations `20261228000000` and `20261229000000`).** Two refinements made while writing the functions:
- Deriving "who is inside" from the latest IN and OUT event is fragile when offline events arrive late, so a table `vehicle_inside` (one row per plate; IN inserts, OUT deletes, the primary key stops a second IN) holds the current state. `gate_event` stays append-only. It replaces the `counted_company_id` column named above with `gate_event.company_id` and `company_counted`, which also give the gate log its company filter.
- `gate_refuse` is a third function: it records `DENIED` (only when the plate is on the blocklist) and `TURNED_AWAY`. A device that was revoked can no longer authenticate, so the quarantine of its queued events needs a separate, device-key-only path; that is listed in known issue 21 and built with the offline sync.


## ADR-017 · Stage 3 plan corrections
**Status.** Accepted. **Context.** Before building requests, passes and notifications, the plan was checked against the Stage 1 and 2 schema.
**Decisions.**
1. **All request and pass writes go through definer functions** (`request_create`, `request_decide`, `request_cancel`, `request_revoke`, `pass_create`, `pass_revoke`), each with one conditional `UPDATE`, as ADR-015 promised. The web role keeps `SELECT` only. `request_decide` serves both the signed-in answer and the link answer; with a token hash it checks the token (unused, unexpired, recipient still allowed) and marks it used in the same transaction as the state change.
2. **Link pages read through definer functions** (`approval_public`, `pass_public`). They change nothing, so a link scanner cannot consume anything. A page for an answered request says so.
3. **One approval token per recipient**, channel `EMAIL`. The SMS carries the same link rather than a second token; the doc said one token per recipient, so this is the literal reading.
4. **The pass code is derived, not stored.** The six-digit code is computed from the pass token and the building (HMAC), only its keyed hash is stored for lookup, and the pass page recomputes it from the token in the URL. A guard types the code; the server hashes it and finds the active pass of the guard's building. A collision with another active pass in the building is a unique-index error, and the server retries with a new token.
5. **Timeouts and message delivery run in the worker.** `escalateAndExpire` (one conditional `UPDATE` each) and `dispatchDue` (rows claimed with `FOR UPDATE SKIP LOCKED`). A message about a request that is no longer open is cancelled, not sent. An email that fails for good moves the same person's SMS to "now" (FR-30). Status `CANCELLED` is added to `notification_status`.
6. **Adapters are fakes.** The only transport is `fakeTransport`: it sends nothing and marks the row `SUPPRESSED_DEMO` (an address containing "bounce" fails, so the fallback can be shown). The rendered message, including the link, is kept in `notification.body_rendered` so the demo outbox can show it. A real adapter would clear it after sending; none is built (known issue 28).
7. **Live update for the guard is polling every 2 seconds**, not server-sent events. FR-17 asks for 5 seconds with a polling fallback; polling alone meets it and is simpler to run behind any host.
8. **Approval window** (FR-18, default 3 hours) becomes a building setting, `approval_window_minutes` (15 to 1440).
9. **A guard reads company admins through `request_recipients`**, which returns only id, name, email and phone of the active admins of one company, because a guard cannot read memberships or users.
**Consequences.** Migrations `20270101000000` and `20270101100000`. The manager is told at escalation, with their own link; they can also answer from the console at any time.

**Addendum to ADR-017 (Stage 3 build).** `pass_create` takes the pass id from the caller (migration `20270101200000`), so the pass token is derived from the id and the server secret and a company can re-open its pass link from the list without storing the token. Link pages send `Referrer-Policy: no-referrer` and `Cache-Control: no-store`.

## ADR-018 · Stage 4 plate reading: engine, pipeline and the accuracy result
**Context.** ADR-007 chose a `PlateReader` interface with one open-source engine, to be verified. The bar was fixed in doc 07 before any measurement: at least 90% exact match on easy and medium synthetic images, 75% on hard ones.
**Decisions.**
1. **Engine, behind `PlateReader`:** a small Python service (`services/reader`, stdlib HTTP server, 127.0.0.1 only, keeps nothing, logs no plate text) combining the `fast-alpr` plate detector (MIT), **Awiros-ANPR-OCR** (an Indian-plate recogniser, Apache-2.0 on its model card) and the `fast-plate-ocr` global model as a second opinion. Each plate is read from one crop first and from two more only when the answer is not clearly right; answers are voted, and a text shaped like a real Indian plate beats one that is not (`indian.py`, which leaves valid shapes alone and only snaps an impossible state code). Without the Awiros files the service falls back to the global model alone. The web app talks to it through `HttpPlateReader`. Licences and open Verify items: `docs/data-sources.md`.
2. **A search for better models** (RapidOCR, Awiros) was done after the first engine scored poorly. Along the way a **bug in my own image generator** (10-character plates drawn wider than the plate, last character cut off) was found and fixed; the first four measurements were on those flawed images and are withdrawn (history in `docs/reader-accuracy.md`). Setup was chosen on the tuning set (seed 4); the verdict comes from a **held-out set** (seed 99) measured once with the frozen setup.
3. **Result:** easy and medium **94.5%** (bar 90%: **met**); hard **40.0%** (bar 75%: **not met**). The bar was not moved. Hard images hide characters behind glare and dirt, and contrast enhancement did not help. Typed entry stays the primary way to identify a vehicle; the photo path is an aid that fills the plate box with a confidence, and the guard checks every letter before pressing Check.
4. **Pipeline.** The app checks the file signature (not name or declared type), 3 MB, and 4 megapixels from the header, reads the body as a stream with a running count, decodes and re-encodes to a new JPEG with sharp (drops all metadata, applies orientation), stores it encrypted (AES-256-GCM, key derived from `APP_SECRET`, object name bound as additional data, strict object-name pattern, atomic write) under `building/{id}/`, and only then calls the reader with the new bytes. Uploads are limited to 20 a minute per user and 120 per building. `plate_read` keeps the text read, confidence, confirmed text and `delete_after` (building `photo_retention_days`). The worker deletes the object first, then clears `image_key` (hourly), skips a row that fails instead of stalling, and reports files that were already missing.
5. **Degrades, never errors.** A reader that is down, slow (6 s timeout) or sends nonsense gives status `unavailable` and the screen says to type the plate. Only a real bug raises an error.
6. **Confirm before decide.** The guard screen puts the suggestion in the plate box; the gate lookup runs only when the guard presses Check, with the box's text. The server records what was confirmed beside what was read, after the lookup and best-effort, so bookkeeping can never block a check.
7. **Privileges.** `app_rw` can insert a plate read and set text, confidence and confirmed text; it cannot delete a read or change `image_key` or `delete_after` (migration `20270101400000`).
**Consequences.** New env: `IMAGE_DIR` (a relative folder is taken from where `npm run` started, so the web app and the worker open the same one), `READER_URL`, `READER_TIMEOUT_MS`. Photo storage is local disk; an object-storage adapter behind `ImageStore` is a staging task. The reader needs Python, about 150 MB of model files and a CPU-only PaddlePaddle; it is optional.

## ADR-019 · Stage 5 demo mode: sandboxes, entry check, role switch, expiry
**Context.** The public demo (PRD section 6) must give each visitor a private, seeded building, never send anything real, and be cheap to run and to clean up.
**Decisions.**
1. **A sandbox is rows, not a database.** One `sandbox` row owns one organisation and one building (doc 03). Everything is created by one definer function, `demo_create_sandbox`, in one transaction, after it checks the caps under an advisory lock: 200 live sandboxes overall with 20 reserved for owner invitations, and 3 live and 3 per hour for each client address (IPv6 grouped by /64, hashed). Without a trusted client address (no proxy configured) the per-client limit cannot exist, so only the global cap applies.
2. **Entry check.** The browser spends about a second finding a hash with 16 leading zero bits for a signed, ten-minute, single-use challenge. This is a speed bump against scripts, not a lock; the caps are the real protection. An owner invitation (`npm run demo:invite`, signed with `APP_SECRET`, expires) skips the check and may use the reserved pool.
3. **No passwords, no second step for sandbox people, and no way to reach a real account.** Sandbox users have no password hash. A session for one is started by `startDemoSession`, which refuses anyone whose user row has no `sandbox_id`. The role switch asks `demo_target(session, role)`, which reads the sandbox from the caller's own session in the database, never from the request. The old session is revoked and a new one started. The guard role uses the sandbox's own tablet, so the guard screen works as it does for real guards.
4. **Nothing is sent.** The existing fake transport marks messages `SUPPRESSED_DEMO`. The outbox page (`demo_outbox`) shows the messages of the caller's own sandbox, including the approval and pass links, so a visitor can act as the company without a mailbox.
5. **Fixed wording (DEMO-9).** In a sandbox a request's purpose is dropped unless it is on a list of five phrases, and a pass visitor's name must be letters only, up to 30. Not the "generated name" the PRD describes (known issue 43).
6. **Samples only.** In a sandbox the guard picks one of the 12 synthetic photos; the server accepts only files whose bytes equal a committed sample, so the demo cannot be used to store pictures.
7. **Expiry.** The worker deletes sandboxes idle for 24 hours or older than 72 every 10 minutes: stored photos first (if one cannot be deleted the sandbox is kept and tried again), then `DELETE FROM sandbox`, which cascades to every row. It leaves a `demo.sandbox_deleted` marker for the building, and the audit retention role may then delete that gone building's audit rows at once (before, it waited a day). A test checks that nothing is left in any table, nor on disk.
**Consequences.** `/demo/reset`, a pause switch and an invitation page for the platform admin are not built (known issue 41). Demo mode is off unless `DEMO_MODE=true`; a private deployment leaves it off.


## ADR-020 · Stage 6 hardening choices

Status: accepted, 2026-12-22. Refines ADR-010 (CSP with nonces) and ADR-019 (demo mode).

- **CSP.** A per-request nonce is made in `apps/web/src/proxy.ts` (Next 16 names middleware `proxy`). Scripts use `'nonce' 'strict-dynamic'`; styles use the nonce, with `style-src-attr 'unsafe-inline'` kept because React sets inline style attributes. In development only, `style-src` allows `'unsafe-inline'` instead of the nonce, because Next's error overlay injects style tags without one and a nonce makes the browser ignore `unsafe-inline`. Production is strict and was checked on a production build: 0 violations on 13 pages in three roles. Cost: pages are rendered per request (already accepted in ADR-010).
- **Sandbox session states.** A session of a sandbox user is either live, expired or not a sandbox. An expired one is signed out and is never treated as an ordinary session, because that would drop the sandbox restrictions in the minutes before the worker deletes it (migration `20270103400000`).
- **Idle limits.** Privileged non-device sessions on a normal account end after 30 minutes idle; guards keep 12 hours. Sandbox users follow the sandbox's own rule.
- **Errors.** `AppError` is recognised by a brand property, not by `instanceof`, because the bundler can load the module twice and a plain `instanceof` turned expected 403 answers into 500s.
- **Health.** `GET /api/health` reports app, database, worker heartbeat (stale after 3 minutes), sandbox count and reader. The worker writes a heartbeat every 30 seconds. Alert wiring waits for a host.
- **Dependencies.** `mysql2` is pinned to 3.27.0 with `overrides` to clear a high finding reachable only through the Prisma CLI; Prisma itself stays on 7.x.
- **Not done, on purpose.** A rate limit on approval-link lookups (known issue 53) and a persistent login lockout, until the client address and a shared store exist.

Full findings: `docs/security-review.md`.


## ADR-021 · Stage 7 launch choices

- **Plate format is a soft hint, not a rule.** Hard rule stays 6 to 12 letters and digits. A note appears when the plate does not match the Indian patterns, once the field is left, so a correct plate never flashes it while being typed. Foreign and older plates still go through. Alternative rejected: refusing non-matching plates, which would lock out legitimate visitors.
- **CI runs `pretest:coverage`.** npm runs `pre<name>` only for the script named, so `test:coverage` did not create the `gatebay_test` database and the first CI run failed. A `pretest:coverage` hook now does.
- **Gitleaks allowlist is narrow.** One made-up storage key used against a throwaway test database, allowed by path and value. Everything else, in the whole history, is still scanned.
- **Licence, takedown contact and hosting are owner decisions** and remain open; nothing was added for them.

## ADR-022 · Known-issues pass (Stage 7)

This pass fixed, reduced or closed 16 known issues: 10, 11, 14, 16, 24, 25, 26 (part), 30, 31 (part), 32 (part), 33, 34 (part), 48, 49, 50 and 53. Statuses are in `docs/known-issues.md`. Choices worth recording:

- **Limits stay in memory.** New limits (pass codes, new requests, link lookups, invitation uses) use the same in-process limiter as the sign-in limit. Moving all of them to the database (issues 12 and 47) is one piece of work for the day a second instance exists. Alternative rejected: a database counter for each now, which adds a write to every gate check.
- **Audit by trigger, not by code.** Membership changes are audited by a database trigger, so a direct SQL change by the web role is covered too. Only changes made inside a signed-in context are recorded.
- **Notification: update narrowed, insert kept.** The web role can now only set `read_at`. Removing its insert right needs a definer function for every queue helper and is left for the day a real sender exists (issue 32).
- **Browser tests in CI run a production build.** A dev server compiles each page on first visit and timed out on a shared runner. The two photo tests run without the reader service, as written: they check that the guard is told to type the plate.
- **HSTS is set per request in `proxy.ts`.** A header read from `APP_URL` in `next.config.ts` is frozen at build time, so an image built without it would never send it.
- **Offline queue: skip only true duplicates.** A tap is dropped only when the newest queued event for the plate already goes the same way; the cached inside list is never used to drop an event.
- **Not done, with reasons.** 21 (quarantine path for a revoked device), 37 (link a photo read to its gate event: touches the decision-critical record path, tests first), 39 (key id in stored photos, reader concurrency), 41 (demo reset and pause), 13 (platform console), 17 (session bound to device proof), 46 (narrower sandbox policies). Each is listed as open.

## ADR-023 · Second known-issues pass: advice from a separate review

An independent review of the ten open gaps (known issues 12, 13, 15, 17, 21, 32, 37, 39, 41, 46, 47) was followed where it held up. Choices:

- **A public demo must have a client address (supersedes ADR-019 item 1 for production).** With no trusted proxy every visitor shares one bucket, so one script could fill every sandbox slot. Production with `DEMO_MODE=true` and `TRUSTED_PROXY` unset now refuses to start. `CLIENT_IP_HEADER` names the header a CDN or host sets.
- **Pause switch (adds to ADR-019).** A one-row table read through a definer function, flipped only by the migration role through `npm run demo:pause`, so a web bug cannot flip it.
- **Reader and sandbox photos.** Sandbox photos are named after their hash (at most twelve files per sandbox), the reader's answer for a sample is remembered, two reads at most run at once, and the reader serves one request at a time. This closes a disk and CPU exhaustion path through the public demo.
- **Definer role pinned by a test.** Not narrowed: its design is wide reads with function-level scoping. The test makes adding a function a deliberate act.
- **Offline plate list wiped on rejection (FR-13).** Unsent events are kept.
- **Deferred with a written design (do before a real deployment):** database-backed limits (12, 47, would supersede ADR-022 bullet 1), a platform-admin console (13), session binding to a device key (17, ADR-010 addendum), quarantine of a revoked device's events (21), photo viewer, event link and key id (37, 39), definer functions for notification insert (32, would supersede ADR-022 'insert kept').

## ADR-024 · Hosting setup: one server with Docker Compose, and data retention

**Context.** The owner will host the demo and has chosen no provider. The retention periods in doc 03 had no jobs.
**Decision.** One Linux server running Compose: Caddy (HTTPS), web, worker, PostgreSQL and an optional plate reader (refines ADR-009; provider still open). Exactly one web and one worker, because limits are in memory. Retention jobs run in the worker with the periods of doc 03. Success and error messages travel in a short-lived cookie, never in the address. An MIT licence file was added under the owner's "do what you think is best" (supersedes the licence line in ADR-021; delete the file to undo).
**Consequences.** Cheap and portable; an update means a short outage. See `docs/deployment.md`.

## ADR-025 · One required check, a tested container, and deploys that go back by themselves

**Context.** Changes went straight to `main`, the production image was never started in CI, and an update on the server was a list of commands to type.
**Decision.** Work goes branch, pull request, squash merge. One job, `ci-passed`, needs all the others, so repository settings name one check and never change when a job is added. CI builds the production image and starts it on an empty database with the commands production uses. The deploy takes a backup, checks out the exact commit that passed, and returns to the previous commit when the health checks fail. Only the newest commit on `main` is deployed, and the server refuses an older one unless told to roll back. The image is built on the server.
**Rejected.** A container registry: with one server it adds an account, a login and clean-up, and saves only the build. The cost is that the server builds the same commit again, so its image is not byte for byte the one CI tested. Undoing database changes automatically: it would lose what was written since the backup, so a person decides. Next.js standalone output: smaller, but the worker, migrations and tools use the same image and need their packages anyway.
**Consequences.** Migrations must keep working with the version before them, or going back is not enough.

## ADR-025 · Closing the open issues before going live (2026-12-27)

**Context.** The known-issues list, an independent bug hunt (18 new defects) and an independent design review were worked through before the first public demo.
**Decisions.**

- **Limits live in PostgreSQL** (supersedes ADR-022 "Limits stay in memory"). Names are hashed and no role can read the table. If the database cannot answer, sign-in and link guessing are refused.
- **Known-device cookie.** An account lock would let a stranger keep the owner out, and no lock would allow guessing. A browser that signed in before gets its own count.
- **Messages through two functions** (supersedes ADR-022 "insert kept"). Going back to the version before this needs the INSERT grant on `notification` again.
- **Roles can be changed** (supersedes the ADR-015 line that they cannot), by a manager, for guards and company admins of their own building.
- **Platform admins see no tenant data.** They create buildings and invite managers. `support_ro` stays empty: a second way in would only be a risk.
- **Older secrets stay usable for files and gate phones**, not for sessions, codes or passes.
- **Free hosting** on Render and Neon for the demo (settles ADR-009 for the demo). Web and worker share a container there, which is acceptable only with invented data.

**Consequences.** A real building still needs a real mailer for sign-in codes. See `docs/known-issues.md`.
