# 05 · Security and threat model

Because this is a public demo, the main risks are not data theft (all data is synthetic) but **abuse, cost, and showing poor practice**. A reviewer may inspect the code and probe the demo. The design therefore applies real-deployment controls to the demo, plus demo-specific limits.

## 1. Assets and trust boundaries

| Asset | Why it matters | In the demo |
|-------|----------------|-------------|
| Tenant isolation | The core promise of a multi-company product | Real, tested |
| Accounts and sessions | Entry point for everything | Real |
| Audit log | Accountability | Real; application roles cannot modify it |
| Plate images | Sensitive in a real deployment | Synthetic images only; still encrypted and expiring |
| Hosting budget | A public demo can be driven to cost | Hard caps |
| Secrets (database, providers, keys) | Total compromise | Host secret store |

Boundaries: browser ↔ app; app ↔ database; app ↔ reader service; app ↔ object storage; app ↔ providers (email, SMS).

## 2. Threat model (STRIDE)

| # | Threat | Category | Control | Test |
|---|--------|----------|---------|------|
| T1 | Company A reads or edits company B's vehicles | Information disclosure, tampering | Row level security, app role without bypass, 404 on foreign ids | Cross-tenant matrix in CI |
| T2 | Guessing or reusing an approval link | Spoofing, elevation | 256-bit random token in `approval_token` (hash only), per recipient, used only by the confirmed POST, expires with request, rate limited; GET changes nothing | Token tests: reuse, expiry, other request, GET then POST |
| T3 | Forged approval by someone who gets the email link forwarded | Spoofing | Link acts on one request only; decision recorded with the channel and IP hash; building manager can reverse an approval within the window | Manual and unit |
| T4 | Password guessing | Spoofing | argon2id, shared limits per account and address in the database, a known-device cookie so strangers cannot lock the owner out, second step for admins | Automated |
| T5 | Session theft | Spoofing | httpOnly, Secure, SameSite=Lax cookies; short lifetime; rotation on login; revoke-all | Header tests |
| T6 | Cross-site request forgery | Tampering | CSRF token on state-changing requests, SameSite cookies, origin check | Automated |
| T7 | Script injection | Tampering | Output encoding by framework, strict Content Security Policy, no inline script except nonce | CSP check in CI |
| T8 | SQL injection | Tampering | Parameterised queries via ORM, no string-built SQL | Static scan |
| T9 | Malicious image upload | Tampering, DoS | Signature check, byte and pixel limits before decode, server-side re-encode, reader isolated | Fuzz samples, decompression bomb |
| T10 | Spreadsheet formula injection through exported CSV | Tampering | Cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with an apostrophe | Unit test |
| T11 | Admin repudiation ("I never approved that") | Repudiation | Append-only audit with actor, channel, time; app role cannot update or delete audit rows | Permission test |
| T12 | Plate or phone number leaks in logs | Information disclosure | Masking in the logger; log review in CI sample | Unit test |
| T13 | Demo abuse: sandbox flood | DoS, cost | Client IP read only from the trusted proxy header; IPv6 grouped by /64; 3 sandboxes per bucket per hour; proof-of-work or interaction check; global cap (200) with a reserved owner-invitation pool; spend alert and pause switch; expiry jobs | Load test, spoofed-header test |
| T14 | Demo abuse: using the demo to send spam | Abuse | Real providers disabled in demo by configuration; outbox viewer only | Config test |
| T15 | Demo abuse: free text used for phishing or illegal content | Abuse | Length limits, banner, 72 h maximum life; public token pages in demo mode show only preset text (DEMO-9); no page shows another visitor's data | Test: public pages contain no free text in demo |
| T16 | Supply chain: malicious dependency | Tampering | Lock file, dependency audit in CI, minimal dependencies, pinned container base images | CI |
| T17 | Leaked secret in repository | Information disclosure | Secret scanner in CI and pre-commit, `.env` ignored, example file only | CI |
| T18 | Operator (platform admin) overreach | Elevation | No access to a tenant's people, cars or plates; every change audited as SUPPORT with its building. `support_ro` stays empty | Test |
| T19 | Timing difference reveals whether a plate exists in another tenant | Information disclosure | Lookups only run inside the caller's tenant; uniform error for foreign ids | Test |
| T20 | Replay of offline events | Tampering | `client_event_id` idempotency; events older than 72 hours rejected; events from revoked devices quarantined; server recomputes `flagged` and validates basis | Test |
| T21 | Demo accounts weakening real identity rules | Elevation | Exemptions apply only to users with `sandbox_id`; sandbox from session not path; session rotation on role switch; no path from a sandbox session to a platform admin | Test: sandbox session calling platform endpoints gets 403 |
| T22 | Email or SMS link scanners open approval links | Tampering | GET never consumes the token; decision needs confirmed POST | Test |
| T23 | Token leakage through Referrer header, access logs, error tracker | Information disclosure | `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on token pages; `/r/*` and `/p/*` paths redacted in proxy logs and error tracker; tokens never in query strings | Header test, log sample review |
| T24 | SSRF or parser exploits through image handling | Tampering | The server never fetches URLs from user input; decode and re-encode on the server; pixel and byte limits before decode; reader container without network access, CPU and memory limits | Fuzz samples, bomb sample |
| T25 | Session fixation | Spoofing | New session id on login, second step and role switch | Test |
| T26 | Time-of-check races (two gates, last bay; double approval) | Tampering | `SELECT ... FOR UPDATE` on occupancy; conditional state updates; unique index on admission per request | Concurrency tests |
| T27 | Rate-limit bypass by rotating IPs or headers | DoS | Limits also keyed on account, token and sandbox; untrusted forwarding headers ignored | Test |
| T28 | Cross-tenant paths that run without context (login, tokens, worker) | Elevation | Fixed SECURITY DEFINER functions with minimal columns, separate `app_worker` credentials, documented in doc 03 section 3.3 | Review and tests |

## 3. Control checklist

### Identity
- [ ] argon2id with tuned parameters; no password hints; breached-password check on set (offline list or k-anonymity API, **Verify** choice).
- [ ] One-time code second step for `building_manager` and `company_admin`.
- [ ] Guard devices: key shown once, stored hashed, revocable.
- [ ] Session cookies `__Host-` prefix, Secure, httpOnly, SameSite=Lax. Idle timeout 30 min for admins, 12 h for guards.
- [ ] Account lockout with increasing delay, not permanent lock.

### Isolation and data
- [ ] Row level security on every tenant table, including `plate_read`, `company_occupancy`, `notification` and `approval_token`; `app_rw` is not owner; `FORCE ROW LEVEL SECURITY` enabled; unset context returns no rows.
- [ ] Roles and definer functions exactly as in doc 03 section 3.
- [ ] `app_rw` and `app_worker` have no `UPDATE` or `DELETE` on `audit_log`; only `audit_retention` may delete aged rows; `audit_log` has no foreign keys.
- [ ] Database and object storage encrypted at rest; TLS 1.2 or higher in transit.
- [ ] Image bucket private; signed URLs are issued only after an authorisation check in the app, live at most 60 seconds, and the key prefix contains the building or sandbox id. A signed URL is a bearer credential, so it is never logged or shown to other roles.
- [ ] Retention jobs delete images and expired sandboxes; a test proves it.

### Application
- [ ] Input validation on every route using shared schemas; reject unknown fields.
- [ ] CSP with nonces (note: nonces force dynamic rendering in Next.js, accepted cost, ADR-010), `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`, HSTS.
- [ ] Rate limits (starting values): login 5 per 15 minutes per account and client address, 30 per client address, and 50 per account from anywhere (one address alone cannot lock someone out); token endpoints 30 per hour per IP; lookup 120 per minute per device; plate-read 20 per minute per device; sandbox creation per DEMO-5.
- [ ] Uniform error responses; no stack traces.
- [ ] Dependency audit and container scan in CI; build fails on high severity.

### Operations
- [ ] Separate staging and production secrets.
- [ ] Backups with a restore drill logged.
- [ ] Alerts: error rate, worker heartbeat missing, sandbox count near cap, spend near budget.
- [ ] Incident notes template in the repository (what, when, impact, fix).

## 4. Privacy position

The demo contains no personal data. A real deployment would process personal data (plates, names, phone numbers, entry times). Notes for that case:
- Under India's DPDP Act the building would likely be the **Data Fiduciary** and the vendor a **Data Processor**; a written contract between them would be needed. **Verify** terminology and duties with a qualified lawyer.
- India's Digital Personal Data Protection Act and Rules apply to such processing. Phased commencement of the Rules means dates matter: **Verify** current dates and obligations with a qualified lawyer before any real deployment.
- Proposed defaults, adjustable per building: plate images 30 days (demo 7); gate events 12 months; audit log 24 months; visitor details 90 days after the visit; vehicle records while active plus 90 days.
- A gate notice and in-app notice would state what is recorded, why, for how long, and how to request deletion.

## 5. Security review before going public

1. Run the cross-tenant matrix and the audit permission test.
2. Run a dependency audit and a container scan.
3. Run an automated scan against staging (for example OWASP ZAP baseline) and record the result.
4. Manually try: approval link reuse, link for another request, guard token on admin endpoints, sandbox A reading sandbox B, oversized and wrong-type uploads.
5. Record findings and fixes in `docs/security-review.md` (created in Stage 6).
