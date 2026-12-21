# HANDOFF: start building GateBay

You are a coding agent picking up a fully planned project. Planning is finished. Your job is to **build it, stage by stage**, starting at Stage 0. Read this file completely, then read `docs/` before writing any code.

## 1. What this is

GateBay (working name, can change) is a gate and parking access system for an office building shared by several companies. A guard identifies a vehicle; the server answers **ALLOW, ASK or DENY**; unknown vehicles are approved by the visited company through a personal link (email or SMS) or the web inbox, with escalation to the building manager. It is a **portfolio project with a public demo**. The owner will host and test it. **All data is synthetic. No real building, people, vehicles or photos, ever.**

The owner builds with AI coding tools and reviews results. Explain what you did in plain language, keep steps small, and never leave the project in a broken state at the end of a session.

## 2. Source of truth

Everything is in `docs/`. If code and docs disagree, **stop and tell the owner**, then fix whichever is wrong and record the change.

| Read first | File |
|------------|------|
| Index and conventions | `docs/00-README.md` |
| What to build, numbered requirements | `docs/01-PRD.md` |
| Components, flows, state machine | `docs/02-architecture.md` |
| Tables, RLS roles, definer functions, retention | `docs/03-erd-and-data-dictionary.md` |
| Endpoints | `docs/04-api-outline.md` |
| Threats and controls | `docs/05-security-and-threat-model.md` |
| Fake data rules | `docs/06-synthetic-data-plan.md` |
| Tests and traceability | `docs/07-test-plan.md` |
| Stages and done-when tests | `docs/08-roadmap.md` |
| Hosting, README, repo layout | `docs/09-portfolio-and-deployment.md` |
| Why each choice was made | `docs/10-decision-log.md` |
| What an independent review found | `docs/11-review-log.md` |

Two copies of the plan also exist for viewing: `GateBay-docs-viewer.html` and `GateBay-plan-page.html`. They are generated from the Markdown. **Edit the Markdown only.**

## 3. Decisions already made (do not reopen without telling the owner)

- Modular monolith: Next.js + TypeScript, PostgreSQL, Prisma plus raw SQL for policies, one worker process, one small plate-reader service (ADR-002, ADR-003).
- Tenant isolation with PostgreSQL **row level security**, non-owner app role, definer functions for paths with no tenant context (ADR-004, doc 03 section 3).
- **Notifications: web inbox, email, SMS** behind adapters. **WhatsApp and web push are optional later add-ons. Do not build or depend on them** (ADR-005).
- Approval by personal single-use links stored hashed in `approval_token`. **GET never changes state**; only a confirmed POST decides (ADR-006).
- The server **recomputes every gate event** and ignores client-sent flags (PRD FR-10a).
- httpOnly cookie sessions, not browser-storage tokens (ADR-010).
- Plate reading behind a `PlateReader` interface, open-source engine first, guard always confirms (ADR-007).
- Demo mode: per-visitor sandboxes, synthetic data, messages shown in an outbox viewer, never sent (ADR-008, PRD DEMO-1 to DEMO-9).
- Weekly scored slot allocation is out of scope (ADR-012).

## 4. Open items

These are not blockers. Use the defaults and keep them easy to change.

| Item | Default to use now | Who decides |
|------|--------------------|-------------|
| Product name and domain | "GateBay", temporary | Owner |
| Hosting provider and monthly budget | Develop locally with Docker; defer provider choice to the end of Stage 0 and **ask the owner for the budget before choosing** (ADR-009) | Owner |
| Plate reader engine | Candidate `fast-alpr`. **Verify licence, model licences and Indian plate support before adopting** (Stage 4) | You, then report |
| Email and SMS providers | Fake adapters only until a real deployment is wanted. **Verify India SMS sender rules before any real SMS** | Later |
| Repository visibility and licence | Private until the owner decides; do not add a licence file without asking | Owner |

## 5. Rules that must never be broken

1. **Synthetic data only.** Fake names, `example.com` emails, deliberately invalid phone numbers, generated plates (doc 06). Never ask for or use real personal data.
2. **No secrets in the repository.** Use `.env` (git-ignored) plus a committed `.env.example`. Add a secret scanner in CI and pre-commit.
3. **Never use the bare database client.** All tenant queries go through the wrapper that sets the RLS context (doc 03 section 3.4). CI must fail on a query without context.
4. **Never give the web app role `BYPASSRLS`, table ownership, or update/delete on `audit_log`.**
5. **Do not copy code or data from any other project**, including the owner's earlier team parking project.
6. **No real email, SMS or WhatsApp sends** in development or demo configuration.
7. Every state change in the approval workflow is one conditional `UPDATE ... WHERE status = <expected>`.
8. Tests come first for the decision engine and tenant isolation.
9. Do not mark a stage done until its "done when" test in `docs/08-roadmap.md` passes. Show the evidence.
10. Anything uncertain from a third party (prices, licences, limits, legal) is a **Verify** item. Check it, record the source and date, do not guess.

## 6. Where to start: Stage 0, then Stage 1

Work in this order and keep each step small and committed.

**Stage 0: setup and data design** (doc 08)
1. Create the repository with the layout in `docs/09` section 4 (`apps/web`, `apps/worker`, `services/reader`, `packages/decision`, `packages/shared`, `packages/seed`, `db`, `docs`, `tools`). Copy `docs/` in unchanged.
2. Strict TypeScript, lint, formatter, test runner (Vitest), pre-commit hooks with secret scanning, `docker compose` for local Postgres, `.env.example`.
3. CI: lint, type check, tests, dependency audit, secret scan, container build.
4. **Spike (do this before any schema work):** a Prisma client extension that wraps each operation in an interactive transaction and calls `set_config('app.user_id' | 'app.building_id' | 'app.company_id' | 'app.role', value, true)` with bound parameters. Add a lint rule banning the bare client. Prove with a test that an **unset context returns zero rows**. If the spike fails, stop and tell the owner; the pre-decided fallback is in ADR-003 (a thin query layer for tenant queries, Prisma for migrations only).
5. Deploy an empty app to staging over HTTPS **only after the owner sets a budget**. Until then, local only.

**Stage 1: foundation** (doc 08, doc 03)
1. Migrations for every table in doc 03, including roles (`app_migrate`, `app_rw`, `app_worker`, `app_definer`, `audit_retention`, `support_ro`), policies using `NULLIF(current_setting('app.x', true), '')::uuid`, `FORCE ROW LEVEL SECURITY`, and the definer functions (login lookup, approval token resolve, pass token resolve, sandbox creation).
2. Auth: argon2id, cookie sessions, one-time code second step for `building_manager` and `company_admin`, shared guard devices, invitations, password reset, session list and revoke.
3. Vehicles: CRUD, CSV dry run and commit (`csv_import` table), company bay limits, `company_occupancy`.
4. Append-only `audit_log` with **no foreign keys**.
5. The **generated tenant-isolation test matrix** (doc 03 section 3.6, doc 07).
6. Seed module with deterministic synthetic data (doc 06).

**Stage 1 is done when:** the isolation matrix passes for every tenant table and role, `app_rw` and `app_worker` cannot update or delete audit rows, and the app runs locally with one command.

Then continue with Stages 2 to 7 in order. Stage 8 (add-ons) only if the owner asks.

## 7. Working style

- Begin each stage by restating the plan and listing the files you will change.
- One commit per logical step, with a clear message.
- After each stage, give the owner: what works, how to run it, test results, and what you could not finish.
- Keep `docs/` current. If you deviate from a decision, add a new entry to `docs/10-decision-log.md` that supersedes the old one. If you find a design flaw, fix the doc and note it in `docs/known-issues.md`.
- Prefer boring, well-known libraries. Add a dependency only with a reason.
- When a requirement has no test, add one and update the traceability matrix (doc 07 section 6).

## 8. Known weak spots to watch

- The design was reviewed once by an independent reviewer and fixed once. **The fixes were not re-reviewed**, so expect small inconsistencies between documents. Report them rather than working around them silently.
- Row level security with connection pooling is the biggest technical risk. Use transaction-local settings only.
- Nonce-based CSP forces dynamic rendering in Next.js (accepted cost).
- Synthetic plate images are easier than real ones. Never claim real-world accuracy.
- Offline guard cache must be encrypted and wiped on sign-out or device revocation (PRD FR-13).
- The public demo can be abused or run up costs. Caps, proof of work, spend alert and a pause switch are requirements, not extras (PRD DEMO-5).

## 9. Reporting back

Finish every session with a short note for the owner:
1. What was completed (with the test evidence).
2. What is next.
3. Decisions or inputs needed from the owner.
4. Any doc changes made.
