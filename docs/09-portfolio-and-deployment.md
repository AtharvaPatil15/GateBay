# 09 · Portfolio and deployment

## 1. What the project should show

| Signal | Where it appears |
|--------|------------------|
| Product thinking | PRD, research notes, scenarios in the demo |
| Data modelling | ERD, constraints, row level security |
| Security awareness | Threat model, tests, security review |
| Reliability | Offline mode, idempotency, worker, restore drill |
| Engineering judgement | Decision log with rejected options |
| Delivery | CI, staging, public demo, release notes |
| Honesty | "Known limits" section in README, reader accuracy on synthetic data stated as such |

## 2. Hosting plan (details in ADR-009)

- One container for the web app, one for the worker, one for the plate reader, one managed PostgreSQL, one private object store.
- Staging and production on the same provider with separate databases and secrets.
- Domain: temporary subdomain first. Final domain after the name is chosen.
- **Verify at build time:** current free-tier limits and prices of the chosen provider; sleeping behaviour of free tiers (a sleeping worker would break timeouts, so the worker must be on an always-on plan or the timeout logic must also run lazily on each request as a safety net).
- Budget: owner sets a monthly cap. The app has a "demo paused" switch that stops sandbox creation when spend or sandbox count reaches the cap.

## 3. Demo behaviour summary

| Item | Behaviour |
|------|-----------|
| Entry | "Try the demo" button, no sign-up |
| Data | Synthetic only, per-visitor sandbox |
| Messages | Shown in an outbox viewer, never sent |
| Images | Built-in samples; free upload off by default |
| Expiry | 24 h idle, 72 h total |
| Limits | 3 sandboxes per IP hash, global cap |
| Reset | One button re-seeds the sandbox |

## 4. Repository layout (proposed)

```
gatebay/
  apps/web/            Next.js app (UI and API routes)
  apps/worker/         timeouts, escalation, retention, sandbox expiry
  services/reader/     plate reader service and interface tests
  packages/decision/   pure decision engine and its table tests
  packages/shared/     plate normaliser, schemas, error codes
  packages/seed/       synthetic data generators
  db/                  migrations, RLS policies, roles
  docs/                this documentation set
  tools/               image generator, scripts
  .github/workflows/   CI
```

## 5. README outline

1. One-line pitch and a GIF of the unknown-car scenario.
2. Live demo link and a note that it uses synthetic data.
3. Features list.
4. Architecture diagram and link to docs.
5. How to run locally (three commands).
6. Tech choices and why (link to decision log).
7. Security approach in five bullets and link to the threat model.
8. Testing: what is covered, how to run.
9. Known limits and what a real deployment would still need.
10. Licence and credits.

## 6. Case-study outline (blog or portfolio page)

Problem → who it is for → what I built → three hard decisions (tenant isolation, approvals with escalation, offline guard app) → what I would do next → numbers (tests, coverage, latency) → links.

## 7. Release checklist before sharing the link

- [ ] Stage 6 checks done and recorded
- [ ] Banner and notices visible
- [ ] Spend alert and caps active
- [ ] Backup restore drill logged
- [ ] README and docs link work from a signed-out browser
- [ ] No secrets in repository history (scanner run on full history)
- [ ] Licence file present; third-party licences listed
- [ ] Contact and takedown address in the footer
