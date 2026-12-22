# 02 · Architecture

## 1. Shape of the system

One web application (modular monolith) plus one worker process and one small plate-reader service. One database. This is deliberately small: one person builds, deploys and explains it.

```mermaid
flowchart LR
  subgraph Clients
    G[Guard PWA]
    C[Company portal]
    B[Building console]
    P[Pass page / Approval page]
    A[Platform console]
  end
  subgraph App["Web app (Next.js, TypeScript)"]
    AUTH[Auth and sessions]
    TEN[Tenancy and roles]
    REG[Vehicle registry]
    DEC[Decision engine]
    REQ[Approval workflow]
    PASS[Visitor passes]
    OCC[Occupancy and bay limits]
    NOT[Notification service]
    AUD[Audit writer]
    DEMO[Demo sandbox manager]
  end
  W[Worker: timeouts, escalation, clean-up, retention]
  R[Plate reader service]
  DB[(PostgreSQL)]
  S[(Encrypted image storage)]
  subgraph Channels
    IN[Web console inbox]
    EM[Email adapter]
    SM[SMS adapter]
    WA[WhatsApp adapter: optional add-on]
  end
  Clients --> App
  App --> DB
  App --> S
  App --> R
  W --> DB
  W --> NOT
  NOT --> IN
  NOT --> EM
  NOT --> SM
  NOT -.-> WA
```

The dashed line is the optional WhatsApp add-on. It is not built in v1 and nothing depends on it.

## 2. Modules and responsibilities

| Module | Responsibility | Depends on |
|--------|----------------|------------|
| auth | Passwords (argon2id), sessions, one-time codes, device registration | db |
| tenancy | Sets the database session context (user, building, company) on every request | auth |
| registry | Vehicles, plate normalisation, CSV import | tenancy |
| decision | Pure function: facts in, result and reason out | none (no I/O) |
| gate | Takes the occupancy locks, gathers facts, calls decision, writes the gate event and updates both counters in one transaction (through definer functions, ADR-016) | registry, decision, passes, requests (read only), occupancy |
| requests | Access requests and their state machine. Never imports gate: an admission marks the request used inside the gate's definer function | notifications |
| passes | Visitor passes, QR and code, revocation | registry |
| occupancy | Owns the counter table and its recompute job; exposes read functions to gate and the console (no import of gate) | db |
| notifications | Templates, channel order, delivery status, fallback | adapters |
| audit | Append-only writer | db |
| demo | Create, reset and expire sandboxes; outbox viewer | all |
| reader client | Calls the plate reader through an interface | reader service |

Rule: the `decision` module performs no database or network access. That keeps it testable with plain input tables.

## 3. Key flows

### 3.1 Unknown vehicle with approval

```mermaid
sequenceDiagram
  participant Guard
  participant App
  participant DB
  participant Worker
  participant Admin as Company admin
  Guard->>App: Plate MH14XX7788, visiting Acme
  App->>DB: Gather facts (registry, passes, blocklist, occupancy)
  App->>App: Decision = ASK (unknown, policy REQUIRE_APPROVAL)
  App->>DB: Create access_request PENDING, audit row
  App->>Admin: Inbox item, email and SMS with one-time link
  Admin->>App: Open link, press Approve
  App->>DB: Request APPROVED (once), audit row
  App-->>Guard: Live update: Approved until 13:00
  Guard->>App: Let in
  App->>DB: gate_event CHECK_IN, occupancy updated
  Note over Worker,DB: If no answer by timeout, worker sets ESCALATED and notifies building manager
```

### 3.2 Plate from image

1. Guard captures an image. The phone downsizes it to at most 1280 px on the long side (a convenience, not trusted).
2. App validates type by file signature, byte size (3 MB) and pixel count (4 megapixels, checked from the header before decoding), then decodes and re-encodes it on the server, which strips metadata, and stores the result encrypted. The reader never receives the original bytes.
3. App calls the reader through the `PlateReader` interface and receives candidates with confidence.
4. Guard sees the text, edits if needed, confirms. Only the confirmed text enters the decision engine.
5. The image is deleted by the worker after the retention period.

### 3.3 Offline entry

The PWA stores events in IndexedDB with a client-generated UUID and sequence number. On reconnect it sends them in order. The server treats the UUID as an idempotency key, so a retry never double-counts, and re-evaluates every event (PRD FR-10a, FR-13). The offline cache holds plates and companies only, encrypted with a non-extractable WebCrypto key kept in the browser (the session cookie is httpOnly, so a key cannot be derived from it; ADR-016), and is wiped on sign-out or device revocation. Because guard sessions last 12 hours and offline events up to 72 hours are accepted, a device that was offline past session expiry syncs after a short re-sign-in, using the device key plus the guard's password.

## 4. Approval state machine

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> APPROVED: admin or manager approves
  PENDING --> DECLINED: admin or manager declines
  PENDING --> ESCALATED: deadline_at reached, worker
  PENDING --> CANCELLED: guard cancels
  ESCALATED --> APPROVED: manager or admin approves
  ESCALATED --> DECLINED: manager or admin declines
  ESCALATED --> CANCELLED: guard cancels
  ESCALATED --> EXPIRED: hard_deadline_at reached, worker
  APPROVED --> REVOKED: manager reverses before use
  APPROVED --> [*]: admitted once or admit_until passes
  DECLINED --> [*]
  EXPIRED --> [*]
  CANCELLED --> [*]
  REVOKED --> [*]
```

Rules:
- Company admins of the visited company and the building manager may answer from `PENDING`; escalation adds notifications to the manager and extends nothing else.
- Every transition is one `UPDATE ... WHERE status = <expected>`; zero rows updated means someone else got there first and the caller sees "already answered".
- An `APPROVED` request admits once: the check-in event sets `consumed_at`; the partial unique index on `gate_event(access_request_id)` enforces it. After `admit_until` an unused approval is ignored by the decision engine.
- Approval tokens (doc 03) are used only inside the same transaction as the transition.

## 5. Notification service

```mermaid
flowchart LR
  E[Event: approval requested] --> T[Template per language]
  T --> I[Inbox item: immediately]
  T --> M[Email: immediately]
  M -->|hard failure| S[SMS now]
  T -->|no answer after sms_after_minutes| S
  S -->|hard failure| X[Flag to building manager]
  D[Deadline reached] --> ESC[Escalate: notify building manager on all channels]
```

Adapter interface (all channels): `send(message) → {providerId, status}`, `parseReceipt(payload) → status`. Adding WhatsApp later means adding one adapter and one row in the channel settings.

| Channel | Role | Demo behaviour | Real deployment |
|---------|------|----------------|-----------------|
| Web console inbox | Always on, primary | Real | Real |
| Email | Default external channel | Written to the in-app outbox viewer, not sent | Transactional email provider |
| SMS | Backup for urgent approvals | Outbox viewer only | SMS provider. **Verify** local sender and template registration rules |
| Web push | Optional add-on, not built in v1 (would add a `PUSH` value to the channel enum) | Off | Optional |
| WhatsApp | Optional add-on | Not built | Optional adapter |

## 6. Deployment

```mermaid
flowchart TB
  U[Browser] -->|HTTPS| CDN[Edge / reverse proxy]
  CDN --> WEB[App container: Next.js]
  WEB --> PG[(Managed PostgreSQL)]
  WEB --> OBJ[(Object storage, private)]
  WEB --> RD[Plate reader container]
  WRK[Worker container] --> PG
  WRK --> OBJ
  GH[GitHub Actions: lint, tests, build] --> REG[Container registry]
  REG --> WEB
  REG --> WRK
```

- Three environments: local (docker compose), staging, production demo. Staging and production use separate databases and secrets.
- Secrets live in the host's secret store, never in the repository. A secret scanner runs in CI.
- The worker is a separate always-running process because timeouts and escalation must fire when nobody is using the site.
- Demo sandboxes are rows in the same database, partitioned by `sandbox_id` on the organisation, and covered by the same row level security. There is no separate database per visitor.

## 7. Cross-cutting concerns

| Concern | Approach |
|---------|----------|
| Time | Stored in UTC, shown in the building's time zone |
| Idempotency | Client UUID on gate events; one-time tokens on approvals |
| Errors | Typed error codes; no internal details to clients |
| Logging | Structured; plates and phone numbers masked; no secrets |
| Configuration | Environment variables validated at startup; app refuses to start if invalid |
| Observability | Health endpoint, error tracker, uptime check, a few business counters |
