# Application security assessment (2026-12-26)

**Prepared by:** OpenAI Codex, at the repository owner's request. This is an AI-assisted review for human review; findings and evidence should be independently verified before remediation or deployment decisions.

## Scope and method

Requested scope: entire repository at baseline commit `431eca207de58fb4c4d6def4e02f15bfbb9321e2`. Review used source and repository security documentation; synthetic data only. No production environment, real users, or production data were accessed. This report records only evidence available during this assessment and does not certify the application as secure.

## Confirmed findings

### Medium: authentication throttles are process-local and permit distributed lockout

**Affected files:** `docs/known-issues.md` (items 47, 61); implementation locations are not established in this report.

**Evidence:** The repository's issue ledger states that authentication and other limits are in memory, reset on restart, and do not aggregate across application processes (item 47). Item 61 states an attacker using ten or more client addresses can reach the 50-attempt per-email limit and lock that account until the window expires; with `TRUSTED_PROXY` unset, the effective limit is five per email for everyone. These are documented behavior/risk statements; this assessment did not independently reproduce them.

**Impact:** Distributed password guessing can evade per-process limits, while attempts against an account can deny its legitimate owner access.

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
