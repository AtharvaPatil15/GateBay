# 08 · Roadmap

Sizes are relative effort (S, M, L), not dates. There is no real customer, so there is no pilot stage. Instead the last stages harden the product and publish a public demo.

```mermaid
flowchart LR
  S0[0 Setup and data design] --> S1[1 Foundation]
  S1 --> S2[2 Guard core]
  S2 --> S3[3 Approvals, passes, notifications]
  S3 --> S4[4 Plate reading]
  S3 --> S5[5 Demo mode]
  S4 --> S6[6 Hardening and review]
  S5 --> S6
  S6 --> S7[7 Public launch and portfolio]
  S7 -.-> S8[8 Optional add-ons]
```

## Stage 0 · Setup and data design (S)
- Final name and domain (can stay temporary).
- Repository, licence decision, branch rules, CI skeleton, pre-commit secret scan.
- Seed module design (doc 06) and the list of fictional companies.
- ADRs 001 to 008 and 010 to 012 accepted; ADR-009 (hosting) decided once a budget is set.
- **Spike (before any schema work):** Prisma client extension that sets RLS context per transaction, with a lint rule banning the bare client, and a test proving an unset context returns no rows.
- **Done when:** empty app deploys to staging over HTTPS from CI, `docker compose up` runs it locally, and the RLS spike passes.

## Stage 1 · Foundation (M)
- Schema and migrations for all tables in doc 03.
- Auth: argon2id, cookie sessions, one-time code, device registration, revoke.
- Tenancy: session variables, RLS policies, non-owner app role.
- Vehicles: CRUD, CSV dry run and commit. Bay limits.
- Audit table with restricted permissions.
- **Done when:** generated isolation matrix passes for all tenant tables and roles; audit update and delete fail for the app role.

## Stage 2 · Guard core (M)
Scope as revised by ADR-016 (read it first):
- Migration: `building_occupancy`, `gate_event.counted_company_id`, reason codes `EXIT` and `AUTO_CLOSE`, table `gate_sync_issue`, definer functions `gate_begin` and `gate_commit`; direct `INSERT` on `gate_event` revoked from the web role.
- Decision engine as a pure module (IN only) with the 60-row table test, written first, then the isolation matrix and permission tests for the new objects.
- Guard PWA shell, gate picker, typed plate lookup, check-in and check-out, live occupancy, refusals. An ASK result ends in "turn away" until Stage 3 adds requests.
- Building manager pages needed to exercise the rules: blocklist, gates, building settings (FR-25), sync-issue review.
- Offline queue with idempotent batch sync, 72-hour limit, revoked-device quarantine.
- Building console: overview and gate log with CSV export. "Requests waiting" shows an empty state until Stage 3.
- Minimal worker: auto-close job and nightly occupancy recompute (FR-12, doc 07 section 7).
- String externalisation from the start; English, Hindi, Marathi for guard pages (approval and pass pages follow in Stage 3).
- Dev tooling: Playwright and the Vitest coverage plugin as dev dependencies.
- **Done when:** end-to-end test completes 20 entries including an offline run (registered vehicles, one flagged unknown, one blocklist denial); two parallel check-ins for the last bay admit exactly one; decision engine branch coverage is 100%.

## Stage 3 · Approvals, passes, notifications (L)
- Access request state machine with worker timeouts and escalation.
- Approval page with single-use token links (GET never consumes), `approval_token` table; live update to the guard; English, Hindi, Marathi for approval and pass pages.
- Visitor passes with QR and six-digit code; duplicate search.
- Notification service: inbox, email adapter, SMS adapter, fallback, delivery status. Provider sandboxes or fakes only.
- **Done when:** unknown-car scenario passes end to end with approve, decline, timeout-escalate and race cases; no real provider is called in demo configuration.

## Stage 4 · Plate reading (M)
- `PlateReader` interface, one open-source engine behind it, optional cloud engine stub.
- Image upload validation, encrypted storage, retention job.
- Confirm-before-decide screen.
- Synthetic image generator and accuracy script. Result recorded against the pre-set bar.
- **Done when:** accuracy report is committed; failure of the reader degrades to typed entry without error.

## Stage 5 · Demo mode (M)
- Sandbox creation with proof-of-work and invitation pool, role switcher, seed, expiry job (storage first, then rows), caps and rate limits, definer functions.
- Outbox viewer, banner, guided tour, "architecture and docs" page.
- **Done when:** a new visitor completes the unknown-car scenario in under 2 minutes in a usability check with 3 people; sandbox deletion leaves zero rows and zero stored objects. Demo sample images that need the reader are generated in Stage 4 (Stage 5 uses typed plates until then).
- **Status:** built and tested; the three-person usability check is open (known issue 40). See ADR-019.

## Stage 6 · Hardening and independent review (M)
- Security checklist in doc 05 completed; ZAP baseline; manual attack list.
- Load test; restore drill; monitoring and alerts.
- Accessibility pass.
- **Done when:** `docs/security-review.md` lists findings and fixes; restore drill logged.

## Stage 7 · Public launch and portfolio (S)
- README with screenshots, architecture diagram, ERD, decision log link, demo link.
- Two-minute demo video or GIFs; case-study write-up (doc 09).
- Link from profile and CV.
- **Done when:** a stranger can open the link, try the demo and find the documentation without help.

## Stage 8 · Optional add-ons (L, only if wanted)
WhatsApp adapter; web push; real email and SMS in a private deployment; gate hardware integration; slot sharing between companies; billing.

## Critical path and risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| Row level security mistakes | Isolation failure | Generated test matrix from Stage 1; never disable policies in tests |
| Reader accuracy below bar | Weak demo of photo feature | Typed entry stays primary; report honestly |
| Scope growth | Never finishing | Stage 8 is explicitly optional; cut Stage 4 before cutting Stage 6 |
| Demo cost spike | Surprise bill | Hard caps, spend alert, ability to switch the demo to read-only |
| Time | Stalled project | Each stage ends in something demonstrable |
