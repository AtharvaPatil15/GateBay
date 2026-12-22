# Security review (Stage 6)

Written 2026-12-22 against commit `6c0269c` plus the expired-sandbox fix described below. Scope: the local build with demo mode on. Nothing is deployed yet, so the checks that need a live host (TLS, encryption at rest, an outside scan, container scan, alerts wired to a pager) are listed as open and not claimed.

## 1. What was run

| Check (doc 05 section 5) | Result | Evidence |
| --- | --- | --- |
| Cross-tenant matrix and audit permission test | Pass | `packages/db/test/isolation-matrix.test.ts`, `roles-and-audit.test.ts`; 630 tests in 20 files pass |
| Dependency audit | Pass after one fix | `npm audit` found `mysql2` (high, reachable only through the Prisma CLI, not used: this project is Postgres only). Pinned to the patched 3.27.0 through `overrides`; `npm audit` now reports 0 vulnerabilities; migrations and tests still pass |
| Container scan | Not run | No image is built or published yet. Open item for the deploy stage |
| ZAP baseline against staging | Not run | Needs a staging host and a downloaded scanner image. Decision for the owner (see section 5) |
| Manual attack list | Pass, 6 scripted probes | `e2e/security.spec.ts`, runs against the real app in a browser context |
| Restore drill | Pass | Section 3 |
| Load test | Pass | Section 4 |
| Accessibility pass | Pass | `e2e/a11y.spec.ts`, axe-core WCAG 2.0/2.1 A and AA on the guard screen, the 6 company admin pages, the 11 manager pages, login and the demo start page (each page's URL is asserted so a redirect cannot pass for a scan). Only serious and critical findings fail the test; minor and moderate are not gated. Public link pages `/r/` and `/p/` are not scanned yet |
| Content security policy on a production build | Pass | 13 pages in the three sandbox roles, 0 violations |

## 2. Findings and fixes

Sources: the Stage 5 review by a separate Sonnet agent, three automated reviews of committed changes, and the attack probes. Each row was fixed in the repository unless it says otherwise.

| # | Finding | Severity | Fix |
| --- | --- | --- | --- |
| 1 | A sandbox manager could send invitations to real people | High | `invite()` refuses a sandbox caller. Test: "cannot invite anyone from inside a sandbox" |
| 2 | Free text reached public pages (company and pass visitor names) | High | `plainInSandbox` allows letters, digits, spaces and a few marks only, in a sandbox. Test: "keeps names that reach public pages plain" |
| 3 | IPv6 clients could pick any address inside their /64 to dodge the per-client cap | Medium | `networkOf` expands to the /64 and unwraps IPv4-mapped addresses. Tests |
| 4 | An entry challenge with extra segments was a second single-use entry | Medium | Exactly three segments required. Test |
| 5 | A sandbox kept working after expiry until the worker deleted it | High | `demo_target` returns nothing for a sandbox past its limits. Test "a sandbox past its limit stops working at once" |
| 6 | **Expired sandbox sessions were taken for ordinary sessions, dropping the sandbox restrictions** (automated review of the fix for 5) | High | New migration `20270103400000`: `demo_target(session, NULL)` answers `sandbox` or `expired`; `authenticate()` returns null for an expired one. Test "a sandbox session past its limit is signed out, never taken for an ordinary session" |
| 7 | The expiry job deleted unconditionally, and one sandbox that failed starved the batch | Medium | Conditional delete that re-checks for new photos, a per-sandbox attempt with backoff. Tests. The review of this stage found the worker did not pass a backoff map, so the backoff worked only in tests; the worker now keeps one for the life of the process (row 16) |
| 8 | `Origin: null` caused a 500; the request body was read whole before the size check | Low | Parse guarded, body streamed with a 2000 byte limit |
| 9 | Empty sample-photo hash set was cached | Low | Not cached when empty |
| 10 | No lookup rate limit: one device could send unlimited checks | Medium | 120 per minute per device or user, error `too_many_checks` (429). Test |
| 11 | No CSP, Permissions-Policy or HSTS | Medium | Per-request nonce CSP in `proxy.ts` (`script-src 'self' 'nonce' 'strict-dynamic'`, `frame-ancestors 'none'`, no `unsafe-eval` in production), Permissions-Policy, HSTS only for production over https. Verified once by hand on a production build; no committed test loads pages and listens for violations, and the header probe only checks the policy text |
| 12 | Cookie names had no `__Host-` prefix | Low | Prefix in production |
| 13 | Admin sessions never idled out | Medium | 30 minute idle limit for privileged non-device sessions (guards keep 12 hours; sandboxes have their own rule) |
| 14 | **Expected errors (a missing CSRF token, a wrong origin) returned 500** | Medium | Found by the attack probes. The bundler loaded the shared error class twice, so `instanceof AppError` failed. `AppError` now matches on a brand property. They answer 403 again. Covered by `e2e/security.spec.ts` |
| 15 | e2e tests picked "the first building", which can be a demo sandbox | Test only | Select a building with no sandbox |
| 16 | Worker never passed the expiry backoff map (found by the Stage 6 review) | Medium | One map kept in `apps/worker/src/main.ts` |
| 17 | The idle limit had no test (review) | Low | `apps/web/test/auth.test.ts` "idle limit" |
| 18 | `/api/health` was public and did a query and a probe on every hit (review) | Low | Answer cached for 5 seconds |

### Attack probes (`e2e/security.spec.ts`)

1. An approval link works once. Opening it again offers no way to answer. (A decline after an approval is refused with `request_closed`: that part is a unit test, `apps/web/test/requests.test.ts`.)
2. A guard cannot open manager pages (they redirect), and a made-up link token shows no actions.
3. Sandbox B cannot see sandbox A's messages or requests; B acting with its own valid token but naming A's company is refused and leaves nothing in A's outbox; A's CSRF token is refused in B's session (403).
4. Uploads: wrong content type (415), over the size limit (413), a file that is not one of the sample photos (a truncated JPEG header here; 403 in a sandbox), a sample photo (accepted).
5. Changes need the session token and a same-site Origin: no token, a foreign origin and a missing origin are 403; a signed-out caller is 401.
6. Response headers (CSP, frame, sniffing, referrer, permissions), cookie flags (httpOnly, SameSite=Lax) and error bodies: our own errors are small JSON with a code only, no stack, no paths.

## 3. Restore drill (2026-12-22)

Local Postgres 18 container, database `gatebay` (dev data with 80 demo sandboxes left by test runs).

1. `pg_dump -Fc` of `gatebay`: 649 KB.
2. Created an empty database, `pg_restore --no-owner`: 0.5 s, no errors.
3. Compared: organisation 81 / 81, building 81 / 81, company 405 / 405, vehicle 3486 / 3486, gate_event 376 / 376, audit_log 762 / 762, sandbox 80 / 80, user 648 / 648.
4. Compared security objects: 110 policies, 26 tables with forced row security, 37 security definer functions, identical on both sides.
5. Dropped the restore database.

Not covered: restoring roles (a real restore needs the six roles created first and their grants re-applied by the migrations; the drill used the same cluster, so roles already existed), point-in-time recovery, and encrypted image storage. For a hosted deploy, repeat the drill from the provider's backup, not from `pg_dump`.

## 4. Load test (`node tools/load.mjs`)

Production build, one machine (app, database and the test client together), guard lookups against a seeded building.

| Concurrency | Requests | Failed | Rate | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- | --- |
| 20 | 2000 | 0 | 409 per second | 40.1 ms | 54.8 ms | 72.5 ms |
| 5 | 500 | 0 | | | 12.0 ms | |

NFR-1 asks for p95 under 300 ms: met with room. This is a lookup path only; plate reading from a photo is slower (median 0.8 s, p95 4.2 s, see `docs/reader-accuracy.md`) and is not part of this test. Numbers from a different machine will differ.

## 5. Checklist status (doc 05 section 3)

Legend: done, partial, open.

**Identity**
- argon2id: done (`packages/shared/src/password.ts`). Breached-password check: **open** (no offline list yet).
- One-time code second step for building manager and company admin: done (sandbox users are exempt by design, they have no passwords).
- Guard device key shown once, hashed, revocable: done (Stage 1).
- Cookies `__Host-`, Secure, httpOnly, SameSite=Lax; idle 30 min admins, 12 h guards: done (this stage). `__Host-` and Secure apply in production only.
- Lockout with increasing delay: partial. Login attempts are throttled per account (5) and per address (30) in memory. There is no persistent lockout or increasing delay, and the throttle resets on restart and does not span instances.

**Isolation and data**
- Row level security everywhere, forced, no owner: done (matrix test).
- Roles and definer functions: done. Two broad policies, `demo_definer_read` and `demo_definer_insert`, let every `app_definer` function read and write sandbox rows (known issue 46).
- Audit log permissions: done (test). Retention role may delete only a deleted building's rows when a marker exists (known issue 44).
- Encryption at rest and TLS: **open** until a host exists. Photos are encrypted by the app before they are stored.
- Private image bucket with short signed URLs: **partial**. Photos are stored in an encrypted local store; nothing in the app reads a stored photo back (no viewer exists), they are written and deleted only. There is no object storage or signed URL yet.
- Retention jobs with a test: done.

**Application**
- Input validation with shared schemas, unknown fields rejected: done for the routes; spot-checked by the probes.
- CSP with nonces, nosniff, referrer policy, frame ancestors, HSTS: done.
- Rate limits: login done; **token endpoints (30 per hour per IP): open**, because the client address is only known behind a trusted proxy, and a global limit would let anyone use up the budget and block real links (the tokens are 256 bit random, so guessing is not realistic, but the control is still missing, known issue 53); **lookup 120 per minute: done this stage**; plate read 20 per minute per user (and 120 per building): done; sandbox creation: done. All in-memory, per process (known issue 47).
- Uniform errors, no stack traces: done and tested.
- Dependency audit in CI: `npm audit --audit-level=high` is in CI and passes now. Container scan: **open**.

**Operations**
- Separate staging and production secrets: **open** (no staging yet).
- Backups with a restore drill logged: drill done (section 3); scheduled backups **open** until a host exists.
- Alerts: `GET /api/health` reports app, database, worker heartbeat (stale after 3 minutes), sandbox count and reader state, answering 503 when the database is down. **Wiring it to an alert channel is open.** See `docs/incident-notes-template.md` for what to alert on and the incident template.
- Incident notes template: done.

## 6. Residual risks

From the Stage 6 review and not changed: HSTS is read from `APP_URL` when the config is evaluated, so an image built without it has no HSTS (set it at build, or move it into `proxy.ts`); `/api/health` returns 200 when the worker is stale or the reader is down, so alert on the words, not the status code; a sandbox's old photos can be deleted before a late new photo stops the deletion, leaving a dangling `image_key` until the next try; the e2e suite is not in CI (known issue 24), so the attack and accessibility specs run locally only; `AppError` matches on a brand property, which fixes the double-loaded module for that class only; other shared classes checked with `instanceof` would have the same weakness; a sandbox company name such as "Pay fee now" is plain text but still readable text.


Recorded as known issues 46 to 53. In short: invitation tokens can be reused and can fill the whole reserve; the in-memory limits do not survive restarts or span instances; behind a proxy that rewrites headers the client address and Origin checks depend on `TRUSTED_PROXY` and correct forwarding; the health endpoint shows the sandbox count to anyone; role switching creates the new session before it revokes the old one; the example env file ships with demo mode on.

## 7. Decisions needed from the owner

1. Hosting budget, so staging can exist and the open items above (TLS, encryption at rest, scheduled backups, ZAP baseline, container scan, alerts) can be closed.
2. Whether to download the OWASP ZAP image and run the baseline against the local build now. It is a download of a large image, so it was not done without a go-ahead.
3. Whether a breached-password check is wanted in the demo (it has no passwords) or only before any real deployment.
