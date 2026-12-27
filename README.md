
https://github.com/user-attachments/assets/a87ed846-c04f-45b6-b623-9eeca50d4c15
# GateBay

[![CI](https://github.com/AtharvaPatil15/GateBay/actions/workflows/ci.yml/badge.svg)](https://github.com/AtharvaPatil15/GateBay/actions/workflows/ci.yml)

Gate and parking access for office buildings that house several companies. A guard checks a vehicle and the server answers **allow**, **ask** or **deny**. When the car is unknown, the company it is visiting approves it from a single-use link on their phone, and the building manager is the fallback.

This is a portfolio project. **All data is synthetic**: invented companies and people, `example.com` addresses, deliberately invalid phone numbers and generated plates. It never sends a real email or text message.

[![Watch the 58-second GateBay demo video](docs/media/gatebay-demo-poster.jpg)](docs/media/gatebay-demo.mp4?raw=true)

**[Watch the demo video](docs/media/gatebay-demo.mp4?raw=true)** . The product screens are recorded from the app with generated demo data. The voice is computer-generated and the music is from HeyGen's catalogue.

https://github.com/user-attachments/assets/859710c4-ab7c-4830-bab1-912b6c21587a

![The unknown-car scenario: the guard checks a car, asks the company, the company approves from a link, the car is let in](docs/media/unknown-car.gif)

## Try it

Run it locally (below) and open http://localhost:3000: in demo mode it goes straight to the demo page. You get a private building with invented data, start as the guard, and switch between the guard, a company admin and the building manager. The "Messages sent" page shows every email and text the building would have sent, with its link. There is no hosted demo: the video above shows the app. To put a copy online for free, follow [the free hosting guide](docs/free-hosting.md).

| Guard checks a known car | Guard checks an unknown car |
| --- | --- |
| ![Allowed](docs/media/02-guard-allowed.png) | ![Not allowed in yet](docs/media/03-guard-unknown.png) |

| The message the company gets | The company's phone |
| --- | --- |
| ![Messages sent](docs/media/04-outbox.png) | ![Approval link on a phone](docs/media/05-approval-link-mobile.png) |

| Building manager overview | Companies |
| --- | --- |
| ![Overview](docs/media/07-manager-overview.png) | ![Companies](docs/media/08-manager-companies.png) |

## What it does

- **Decision engine** with a fixed order of rules (blocklist, validity, company status, bay limits, visitor pass, unknown-vehicle policy). Pure code, tested on its own.
- **Approvals with escalation.** A personal single-use link by email or text, a web inbox, timeouts, and escalation to the building manager. Every state change is one conditional `UPDATE`, so a link and a console click racing produce exactly one winner.
- **Guard app (PWA)** that works offline: saved plate list, queued entries that sync once, in English, Hindi and Marathi.
- **Plate reading from a photo** with a replaceable reader service. Measured accuracy is published, including the part that falls short.
- **Tenant isolation in the database.** Row level security on every tenant table, forced, with the web role unable to bypass it.
- **Demo sandboxes.** Each visitor gets their own building, created by one database function with caps, an entry check and expiry that deletes photos, then rows, then audit rows.

## Run it locally

Needs Node 26 (22 also works), npm and Docker. The browser tests and the picture tool also need `npx playwright install chromium`; the GIF needs ffmpeg; plate reading needs Python 3.

```
npm install
npm run dev
```

`npm run dev` creates `.env` from `.env.example` if missing, starts the database, applies migrations, seeds synthetic data once and starts the web app at http://localhost:3000. `DEMO_MODE=true` is already set in `.env.example`, so the sandbox start page at http://localhost:3000/demo works at once.

Two more programs are optional and run in their own terminals: `npm run worker` (request timeouts, escalation to the manager, retention and sandbox expiry; without it requests never time out) and, for photo reading, `npm run reader:models` once and then `npm run reader`. Without the reader the guard types the plate by hand.

- Test accounts are written to `.local/credentials.txt` (git-ignored). Managers and company admins also get a one-time code; in development it is printed in the terminal and shown at http://localhost:3000/dev/outbox. Nothing is ever sent.
- `npm test` runs the suite against a separate database (`gatebay_test`). `npm run e2e` runs the browser suite against the running dev server. `npm run check` runs lint, format, types, tests with coverage, the secret scan and the dependency audit in one go.
- `npm run db:reset` wipes and reseeds the development database. `node tools/capture-media.mjs` regenerates the pictures above.
- Two clones on one computer: set `COMPOSE_PROJECT_NAME` and `DB_PORT` in the second one's `.env`, or both use the same database.

## Architecture

```mermaid
flowchart LR
  G[Guard PWA] --> W
  C[Company portal and approval link] --> W
  B[Building console] --> W
  W["Web app<br/>Next.js, TypeScript<br/>decision engine, approvals, auth"]
  W --> DB[(PostgreSQL<br/>row level security)]
  W --> R[Plate reader service<br/>Python]
  W --> S[(Encrypted photo storage)]
  K[Worker<br/>timeouts, escalation,<br/>retention, sandbox expiry] --> DB
  K --> S
```

One modular monolith, one worker, one small reader service, one database. Details, the data model and the API outline are in [docs/](docs/00-README.md): [architecture](docs/02-architecture.md), [data model](docs/03-erd-and-data-dictionary.md), [decision log](docs/10-decision-log.md) with the options rejected.

### Data model

The core of it. Tenant tables carry `building_id` and are covered by row level security; the full diagram with every column is in the [data dictionary](docs/03-erd-and-data-dictionary.md).

```mermaid
erDiagram
  BUILDING ||--o{ GATE : has
  BUILDING ||--o{ COMPANY : hosts
  COMPANY ||--o{ VEHICLE : registers
  COMPANY ||--o{ VISITOR_PASS : issues
  COMPANY ||--o{ ACCESS_REQUEST : "is asked"
  ACCESS_REQUEST ||--o{ APPROVAL_TOKEN : "links for"
  ACCESS_REQUEST |o--o{ NOTIFICATION : triggers
  GATE ||--o{ GATE_EVENT : records
  VEHICLE |o--o{ GATE_EVENT : "matched in"
  VISITOR_PASS |o--o{ GATE_EVENT : "used in"
  ACCESS_REQUEST |o--o{ GATE_EVENT : "leads to"
  GATE_EVENT |o--o{ PLATE_READ : "may have"
  USER ||--o{ MEMBERSHIP : holds
  BUILDING |o--o{ MEMBERSHIP : scopes
  COMPANY |o--o{ MEMBERSHIP : scopes
  BUILDING ||--o{ AUDIT_LOG : "scope, no foreign key"
```

## Security

- Tenant isolation is enforced by the database, not only by queries: forced row level security, a web role with no bypass, and no update or delete on the audit log. A cross-tenant test matrix runs on every table.
- Approval links are random 256-bit single-use tokens; opening one changes nothing, answering uses it up.
- Per-request nonce Content Security Policy, `frame-ancestors 'none'`, same-site checks on every change, `__Host-` cookies in production, an idle limit for admin sessions, rate limits on sign-in, lookups and photo reads.
- Demo sandboxes cannot send to real people, cannot put free text on public pages and can read only the built-in sample photos.
- The [threat model](docs/05-security-and-threat-model.md) and the [Stage 6 security review](docs/security-review.md) list what was tried, what was found and fixed, and what is still open.

## Testing

| What | Count or result |
| --- | --- |
| Unit and database tests (decision engine, tenant isolation matrix, approvals, auth, demo, retention) | 1090 in 49 files |
| Browser tests (guard offline run, approvals, demo scenario, attack probes, accessibility with axe) | 28 tests |
| Load test, one machine | 409 requests per second, p95 55 ms at 20 concurrent (target: under 300 ms) |
| Restore drill | counts, 110 policies and 37 definer functions identical after restore |
| Plate reading, held-out synthetic images | easy and medium 94.5 percent (bar 90); **hard 40 percent (bar 75, not met)** |

See the [case study](docs/case-study.md) for the decisions behind it.

Plate accuracy is measured on generated images only, never on real vehicles. See [docs/reader-accuracy.md](docs/reader-accuracy.md).

## Pipeline

Every change goes branch, pull request, checks, squash merge ([CONTRIBUTING.md](CONTRIBUTING.md)).

```mermaid
flowchart LR
  PR[Pull request<br/>or push to main] --> S[Lint, format, types]
  PR --> T["Unit and database tests<br/>coverage floor, 100% on the decision engine"]
  PR --> E[Browser tests<br/>2 shards, production build]
  PR --> P[Plate reader tests]
  PR --> I["Container: build, start on an empty database,<br/>health check, vulnerability scan"]
  PR --> A[Dependency audit<br/>and secret scan]
  S & T & E & P & I & A --> OK{ci-passed}
  OK -->|main only, switched off<br/>until a server exists| D["Deploy: backup, exact commit,<br/>health check, or roll back"]
```

- `ci-passed` is the only check a protected branch needs to require.
- The container is started the way production starts it: roles, migrations, web, worker, then the same health checks ([smoke-test.sh](deploy/scripts/smoke-test.sh)). The image holds no test tools and no npm.
- Actions are pinned to a commit, and Dependabot proposes updates every week. CodeQL runs once the repository is public.
- The deploy uses a `production` environment that can ask for approval. How to switch it on: [deployment guide](docs/deployment.md#9-automatic-deploys).

## Known limits

- **Not hosted.** There is no public live demo. The [free hosting guide](docs/free-hosting.md) gets a copy online on Render and Neon. A real building also needs a real email sender and the setup for one server: HTTPS, backup, restore and restore drill ([deployment guide](docs/deployment.md)). Still missing: a real server, disk encryption, off-server backups, alerts and an outside security scan. The list is in [docs/security-review.md](docs/security-review.md).
- **Hard photos are read poorly** (40 percent), so the guard screen always lets a person type or correct the plate.
- **One container was tested.** Sign-in and other limits are counted in the database, but running several web processes has not been tried.
- **Hindi and Marathi text has not been reviewed by a speaker.** Treat it as a draft, including the plate-format hint on the guard screen.
- **Not tested with real guards or real traffic.** Both the unit and the browser suites run in continuous integration, against synthetic data only.
- All numbered known issues are in [docs/known-issues.md](docs/known-issues.md).

A real deployment would also need a data-processing agreement, a gate notice, a retention review with a lawyer, and real email and text providers. See the privacy position in the threat model.

## Credits

Plate reading uses open models (fast-alpr detector, Awiros ANPR OCR); sources and licences are in [docs/data-sources.md](docs/data-sources.md). Fonts and icons are listed there too. The code is under the [MIT licence](LICENSE); the models, fonts and icons keep their own licences.
