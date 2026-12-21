# GateBay documentation

GateBay (working name) is a gate and parking access system for office buildings shared by many companies. A guard identifies a vehicle, the system answers ALLOW, ASK or DENY, and unknown vehicles are approved by the company being visited.

**Project type:** portfolio project, publicly hosted as a demo. It uses **synthetic data only**. No real building, no real people, no real plate photos.

## Reading order

| # | Document | Purpose |
|---|----------|---------|
| 01 | PRD | What we build, for whom, with numbered requirements and acceptance criteria |
| 02 | Architecture | Components, request flows, deployment |
| 03 | ERD and data dictionary | Tables, keys, constraints, tenant isolation |
| 04 | API outline | Endpoints, roles, errors |
| 05 | Security and threat model | Threats, controls, demo-specific abuse protection |
| 06 | Synthetic data plan | How all test and demo data is generated and kept safe |
| 07 | Test plan | What is tested, how, and the bar to pass |
| 08 | Roadmap | Stages, deliverables, done-when tests |
| 09 | Portfolio and deployment | Hosting, demo mode, README and case-study outline |
| 10 | Decision log | One record per decision (ADR-001 to ADR-012) |
| 11 | Review log | Independent review findings and what was changed |

## Conventions

- Requirement IDs: `FR-` functional, `NFR-` non-functional, `SEC-` security, `DEMO-` demo mode.
- Plates are always stored normalised: uppercase, only letters and digits.
- Anything marked **Proposed** is a default the owner can change. Anything marked **Verify** must be checked at build time (prices, licences, third-party limits) because it can change.
- Role names: `platform_admin`, `building_manager`, `company_admin`, `guard`.
- Not legal advice. The privacy section lists what a real deployment would need.

## Scope in one paragraph

Version 1 delivers: multi-tenant registry of vehicles with per-company bay limits, a guard console (PWA) with an access decision engine, approval requests with timeout and escalation, visitor passes with QR, a building console with live occupancy, an append-only audit log, plate reading from images behind a swappable interface, notifications through the web console inbox, email and SMS (a sandbox that shows messages in-app for the demo; real providers behind adapters), and a self-service **demo mode** where each visitor gets a temporary sandbox building filled with synthetic data.

## Explicitly out of scope for v1

WhatsApp (designed as an optional add-on adapter, not built), real email or SMS delivery to real people from the public demo, gate hardware (barriers, fixed cameras), billing, weekly scored slot allocation, native mobile apps, real customer data.
