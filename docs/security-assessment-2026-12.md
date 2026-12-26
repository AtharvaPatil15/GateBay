# Application security assessment (2026-12-26)

**Prepared by:** OpenAI Codex, at the repository owner's request. This is an AI-assisted review for human review; findings and evidence should be independently verified before remediation or deployment decisions.

## Scope and method

Requested scope: entire repository at baseline commit `431eca207de58fb4c4d6def4e02f15bfbb9321e2`. Review used source and repository security documentation; synthetic data only. No production environment, real users, or production data were accessed. This report records only evidence available during this assessment and does not certify the application as secure.

## Confirmed findings

### Medium: authentication throttles are process-local and permit distributed lockout

**Affected files:** `docs/known-issues.md` (items 47, 61); `apps/web/src/server/auth/service.ts` (`login`) and `apps/web/src/server/throttle.ts`.

**Evidence:** The repository's issue ledger states that authentication and other limits are in memory, reset on restart, and do not aggregate across application processes (item 47). Item 61 states an attacker using ten or more client addresses can reach the 50-attempt per-email limit and lock that account until the window expires; with `TRUSTED_PROXY` unset, the effective limit is five per email for everyone. These are documented behavior/risk statements; this assessment did not independently reproduce them. The follow-up below did.

**Impact:** Attempts against an account from ten or more addresses can deny its owner access for up to 15 minutes. A restart, or a second web process, would also give a guesser a fresh allowance; the supported setup runs exactly one web process, so the second case does not apply today. Demo visitors have no passwords and are not affected.

**Remediation:** Use a shared, atomic rate-limit/lockout store with bounded per-account and per-network controls, progressive delay, and safe recovery. Trust forwarded client addresses only from the configured proxy chain. Add multi-instance and proxy-header regression tests.

## Deployment and validation risks (not confirmed exploitable vulnerabilities)

- The security review says there is no deployed host and leaves TLS, encryption at rest, scheduled backups, external scanning, container scanning, and pager alerts open (`docs/security-review.md`). Backup off-site recovery/encryption therefore cannot be validated here.
- The issue ledger says the deployment workflow has not run against a real server and CodeQL does not run while the repository is private (`docs/known-issues.md`, item 60).
- `docs/known-issues.md` item 39 leaves stored-file key identifiers/rotation behavior unresolved. The same item documents earlier reader concurrency and timeout gaps as partially addressed; this assessment did not independently test the service boundary or network policy.
- Platform-admin completeness and audit coverage were not independently exercised against a live PostgreSQL instance or runtime. No claims of full RLS, grant, definer-function, or endpoint test coverage are made here.

## Checks executed

- `npm audit --audit-level=high` — completed; reported 0 vulnerabilities.
- `npm run reader:test` — completed; 9 Python unit tests passed.

## Checks not executed

- Full test suite, lint, typecheck, coverage, secret scan, end-to-end/browser security tests, and database migration/RLS matrix.
- Runtime reproduction of the documented throttling behavior.
- PostgreSQL role/grant/RLS/`SECURITY DEFINER` review and database-backed probes.
- Container image build/scan, production Compose validation, GitHub Actions execution, CodeQL, ZAP, or any live-host tests.
- Backup encryption, off-site restore, monitoring, and alert delivery.

## Limitations

The assessment did not complete an exhaustive endpoint-by-endpoint or SQL-policy-by-SQL-policy review, and did not independently verify every issue recorded in project documentation. No fixes are claimed in this change. The single confirmed finding above is documentation-supported and requires implementation-level verification before remediation is considered complete.

## Follow-up check (2026-12-27)

A second AI-assisted check ran against the same commit, `431eca2`, on a local PostgreSQL 17 with synthetic data.

| Left open above | Result |
| --- | --- |
| Reproduce the sign-in lockout | **Confirmed.** With 60 wrong passwords from 20 addresses, 50 are tried and the rest refused, and an address never seen before is then refused as well. The tests "a cap per email holds across many clients" and "signing in does not give a guesser a fresh allowance" in `apps/web/test/auth-hardening.test.ts` pin this |
| Lint, format, types, coverage, secret scan, audit | Pass (`npm run check`) |
| Full unit and database suite | 744 tests pass |
| Tenant isolation, grants and definer functions | Pass, within the 744 (`isolation-matrix.test.ts`, `roles-and-audit.test.ts`) |
| Browser security tests | Pass in CI on `431eca2` |
| Container image build and scan | Pass in CI: built, started like production, and scanned by Trivy for high and critical problems that have a fix |
| CodeQL | Pass on pull request 8, after the repository became public: JavaScript and TypeScript, Python, and the workflows. No alerts in the application. Two on `main`, both in `GateBay-docs-viewer.html`, a planning page that is not part of the app and shows only text stored inside it |
| ZAP, TLS, off-site backups, alerts | Open until there is a server |

**The finding stays open.** The fix is to keep the counts in the database, with a way for the owner to get in while someone else is guessing (known issues 12, 47 and 61).
