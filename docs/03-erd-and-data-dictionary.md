# 03 · ERD and data dictionary

Conventions: every table has `id` (UUID primary key, except `audit_log` which uses a bigint sequence so ordering is visible), `created_at`, `updated_at` (UTC). Every foreign key is a real constraint unless stated. No soft delete; use status columns. Tables marked **[tenant]** carry `building_id` and are covered by row level security (RLS). All tenant tables, including `plate_read`, `company_occupancy`, `notification` and `approval_token`, carry their own `building_id`.

## 1. Entity relationship diagram

```mermaid
erDiagram
  SANDBOX |o--o{ ORGANISATION : "demo only"
  SANDBOX |o--o{ USER : "demo only"
  ORGANISATION ||--o{ BUILDING : owns
  BUILDING ||--o{ GATE : has
  BUILDING ||--o{ COMPANY : hosts
  USER ||--o{ MEMBERSHIP : holds
  BUILDING |o--o{ MEMBERSHIP : scopes
  COMPANY |o--o{ MEMBERSHIP : scopes
  USER ||--o{ SESSION : opens
  GUARD_DEVICE |o--o{ SESSION : "device sessions"
  BUILDING ||--o{ GUARD_DEVICE : registers
  USER ||--o{ OTP_CHALLENGE : "second step"
  USER ||--o{ AUTH_TOKEN : "invite and reset links"
  BUILDING |o--o{ AUTH_TOKEN : scopes
  COMPANY ||--o{ VEHICLE : registers
  COMPANY ||--|| COMPANY_OCCUPANCY : counts
  COMPANY ||--o{ VISITOR_PASS : issues
  VEHICLE |o--o{ GATE_EVENT : "matched in"
  VISITOR_PASS |o--o{ GATE_EVENT : "used in"
  ACCESS_REQUEST |o--o{ GATE_EVENT : "leads to"
  GATE ||--o{ GATE_EVENT : records
  GUARD_DEVICE |o--o{ GATE_EVENT : captured
  USER |o--o{ GATE_EVENT : "guard"
  GATE_EVENT |o--o{ PLATE_READ : "may have"
  COMPANY ||--o{ ACCESS_REQUEST : "is asked"
  USER |o--o{ ACCESS_REQUEST : "decided by"
  ACCESS_REQUEST ||--o{ APPROVAL_TOKEN : "links for"
  USER |o--o{ APPROVAL_TOKEN : "recipient"
  ACCESS_REQUEST |o--o{ NOTIFICATION : triggers
  VISITOR_PASS |o--o{ NOTIFICATION : "pass delivery"
  USER |o--o{ NOTIFICATION : receives
  BUILDING ||--o{ BLOCKLIST_ENTRY : lists
  BUILDING ||--o{ CSV_IMPORT : stages
  BUILDING ||--o{ AUDIT_LOG : "scope, no FK"

  SANDBOX { uuid id PK timestamp expires_at timestamp hard_expires_at timestamp last_active_at string created_ip_bucket }
  ORGANISATION { uuid id PK string name uuid sandbox_id FK }
  BUILDING { uuid id PK uuid organisation_id FK string name string timezone int total_bays enum quota_mode enum unknown_policy int escalation_minutes int sms_after_minutes int hard_timeout_minutes int auto_close_hours int photo_retention_days int event_retention_months }
  GATE { uuid id PK uuid building_id FK string name }
  COMPANY { uuid id PK uuid building_id FK string name int bay_limit enum status }
  USER { uuid id PK uuid sandbox_id FK string email UK string phone_e164 string password_hash string display_name bool mfa_enabled enum status }
  MEMBERSHIP { uuid id PK uuid user_id FK uuid building_id FK uuid company_id FK enum role }
  SESSION { uuid id PK uuid user_id FK uuid device_id FK uuid active_building_id FK string token_hash timestamp expires_at timestamp revoked_at }
  GUARD_DEVICE { uuid id PK uuid building_id FK string label string key_hmac timestamp revoked_at }
  OTP_CHALLENGE { uuid id PK uuid user_id FK string code_hash int attempts timestamp expires_at timestamp used_at }
  AUTH_TOKEN { uuid id PK enum kind string token_hash UK uuid user_id FK uuid building_id FK timestamp expires_at timestamp used_at }
  VEHICLE { uuid id PK uuid building_id FK uuid company_id FK string plate_norm string owner_name enum vehicle_type bool active date valid_until }
  COMPANY_OCCUPANCY { uuid company_id PK uuid building_id FK int inside_count timestamp recomputed_at }
  VISITOR_PASS { uuid id PK uuid building_id FK uuid company_id FK uuid created_by FK string visitor_name string visitor_phone string visitor_email string plate_norm string code_hmac string token_hash timestamp valid_from timestamp valid_to int max_entries int entries_used enum status }
  ACCESS_REQUEST { uuid id PK uuid building_id FK uuid company_id FK uuid created_by_guard FK string plate_norm string purpose enum status timestamp deadline_at timestamp hard_deadline_at uuid decided_by FK enum decided_channel timestamp decided_at timestamp admit_until timestamp consumed_at }
  APPROVAL_TOKEN { uuid id PK uuid building_id FK uuid access_request_id FK uuid recipient_user_id FK string token_hash enum channel timestamp expires_at timestamp used_at }
  GATE_EVENT { uuid id PK uuid client_event_id UK uuid building_id FK uuid gate_id FK uuid device_id FK uuid guard_user_id FK uuid vehicle_id FK uuid visitor_pass_id FK uuid access_request_id FK string plate_norm enum direction enum result string reason_code boolean flagged timestamp occurred_at }
  PLATE_READ { uuid id PK uuid building_id FK uuid gate_event_id FK string image_key string text_read float confidence string text_confirmed timestamp delete_after }
  NOTIFICATION { uuid id PK uuid building_id FK uuid access_request_id FK uuid visitor_pass_id FK uuid user_id FK enum channel string recipient_address string template string body_rendered string status string provider_id timestamp send_after timestamp sent_at timestamp read_at }
  BLOCKLIST_ENTRY { uuid id PK uuid building_id FK string plate_norm string reason uuid added_by FK }
  CSV_IMPORT { uuid id PK uuid building_id FK uuid company_id FK uuid created_by FK jsonb rows_accepted jsonb rows_rejected enum status timestamp expires_at }
  AUDIT_LOG { bigint id PK uuid building_id string actor_kind uuid actor_id string action string subject_type uuid subject_id jsonb detail timestamp at }
```

Notes
- `GATE_EVENT.vehicle_id`, `visitor_pass_id`, `access_request_id` are nullable; at most one is the admission basis.
- `AUDIT_LOG.building_id` and `actor_id` are **plain UUID columns without foreign keys** on purpose (see section 3.5), so deleting a building or user never cascades into the log.
- `COMPANY ||--|| COMPANY_OCCUPANCY`: the occupancy row is created in the same transaction as the company.
- `USER.sandbox_id` and `ORGANISATION.sandbox_id` are indexed and have `ON DELETE CASCADE`.

## 2. Data dictionary

### sandbox (demo only, not tenant-scoped)
Holds `expires_at` (24 h after last activity), `hard_expires_at` (72 h after creation), `created_ip_bucket` (HMAC of the client IP, IPv6 grouped by /64). Only the worker role may delete sandboxes.

### organisation
`name` required. `sandbox_id` nullable FK, `ON DELETE CASCADE`, not unique (one sandbox may hold one organisation in v1; enforced by a unique index).

### building [tenant root]
| Column | Rules |
|--------|-------|
| organisation_id | FK |
| name, timezone | timezone is an IANA name |
| total_bays | int ≥ 0; total parking capacity of the building |
| quota_mode | `WARN`,`BLOCK`; default `WARN`; applies to both company limits and the building total |
| unknown_policy | `REQUIRE_APPROVAL`,`ADMIT_AND_FLAG`; default `REQUIRE_APPROVAL` |
| escalation_minutes | 1 to 30, default 5 |
| sms_after_minutes | 0 to 30, default 2; 0 sends SMS at the same time as email |
| hard_timeout_minutes | 5 to 120, default 30; must exceed `escalation_minutes`; after it an unanswered request becomes `EXPIRED` |
| auto_close_hours | 6 to 48, default 18; see section 6 |
| photo_retention_days | 1 to 90, default 30 (demo 7, but never more than the sandbox lifetime) |
| event_retention_months | 1 to 36, default 12 |
| notify_channels | ordered list of `INBOX`,`EMAIL`,`SMS`; `INBOX` always first. Plan: inbox and email are sent at once; SMS is sent when no answer after `sms_after_minutes` or on hard failure |

### company [tenant]
`name` unique per building. `bay_limit` ≥ 0. `status`: `ACTIVE`, `SUSPENDED`. A suspended company's vehicles resolve as inactive and its passes cannot be used.

### user, membership, session, otp_challenge
- `user.email` unique, lower-cased. `phone_e164` optional, required for SMS delivery. `password_hash` argon2id. `mfa_enabled` true is required for `building_manager` and `company_admin` **except users with `sandbox_id` set** (demo exemption; see doc 05 T21).
- `membership(user_id, building_id, company_id, role)`. Check constraints: `guard` and `building_manager` → `company_id` NULL, `building_id` set; `company_admin` → both set; `platform_admin` → both NULL. Unique on (user, building, company, role).
- `session.token_hash` stores a hash only. `device_id` is set for guard sessions; revoking a device revokes its sessions. `active_building_id` is the building the user is currently acting in; it is validated against memberships at login and on switch.
- A manager may change a guard's or company admin's role and company through `change_membership`; their sessions end when it changes.
- `otp_challenge` stores a hashed six-digit code, attempt counter (max 5) and expiry (10 minutes). Delivery of the code is by email (default) or SMS. TOTP authenticator support is a possible later option.

### guard_device
Shared gate phones are the normal case, so a device is **not** bound to one user. Guards sign in on a registered device with email plus password (no second step on a registered device) or a per-guard PIN set by the building manager (**Proposed**: password). The device key is generated once, shown once, and stored as `key_hmac`. A device sends its key with every request; a revoked device is rejected immediately and its sessions are ended. Events queued by a device revoked later are quarantined (see doc 02 section 3.3).

### vehicle [tenant]
| Column | Rules |
|--------|-------|
| plate_norm | `^[A-Z0-9]{6,12}$` |
| unique | partial unique index on (building_id, plate_norm) where `active` |
| vehicle_type | `CAR`,`TWO_WHEELER`,`OTHER` |
| valid_until | nullable date; after it the vehicle resolves as expired |

### company_occupancy [tenant]
One row per company: `inside_count`. Updated in the same transaction as every IN, OUT and auto-close event, under `SELECT ... FOR UPDATE` on this row (see doc 04 `POST /gate/events`). A nightly job recomputes from events, writes `recomputed_at`, and logs any drift to the audit log.

### visitor_pass [tenant]
| Column | Rules |
|--------|-------|
| visitor_name | required; first name only is shown on the public page |
| visitor_phone, visitor_email | optional, used to deliver the pass; deleted with the retention job |
| plate_norm | nullable. A plate-less pass is **bound to the plate confirmed at the first check-in**; after binding it works for that plate only |
| code_hmac | HMAC-SHA256 of the six-digit code with a server-side pepper (deterministic so it can be indexed; the pepper stops offline guessing from a database leak) |
| token_hash | hash of the random link token |
| max_entries, entries_used | default 1 and 0; entry allowed while `entries_used < max_entries` and inside the window |
| status | `ACTIVE`,`USED`,`REVOKED`,`EXPIRED` |
| checks | `valid_to > valid_from`; unique (building, code_hmac) among `ACTIVE` passes |

### access_request [tenant]
| Column | Rules |
|--------|-------|
| status | `PENDING`,`ESCALATED`,`APPROVED`,`DECLINED`,`EXPIRED`,`CANCELLED`,`REVOKED` (state machine in doc 02) |
| deadline_at | when escalation happens (`created_at` + `escalation_minutes`) |
| hard_deadline_at | when an unanswered request expires (`created_at` + `hard_timeout_minutes`) |
| decided_by, decided_channel | user and `INBOX`,`EMAIL_LINK`,`SMS_LINK` |
| admit_until | set on approval (default now + 3 hours, within the building's setting) |
| consumed_at | set when the admitted vehicle checks in; an approval admits once |
| unique | partial unique index on (building_id, company_id, plate_norm) where status in (`PENDING`,`ESCALATED`) |

### approval_token [tenant]
One row per recipient per request. `token_hash` is a hash of 256 random bits; the raw token appears only in the link. `used_at` is set only when the decision POST succeeds. Opening the page (GET) never changes state. After escalation new rows are created for the building manager. Tokens expire with the request.

### gate_event [tenant]
| Column | Rules |
|--------|-------|
| client_event_id | unique idempotency key from the device |
| direction | `IN`,`OUT` |
| result | `ALLOWED`,`ALLOWED_FLAGGED`,`DENIED`,`TURNED_AWAY`,`AUTO_CLOSED` (an `OUT` event created by the system) |
| reason_code | decision engine code (section 4) |
| flagged | server-computed, never taken from the client |
| unique | partial unique index on (access_request_id) where direction `IN` and result starts with `ALLOWED`, so an approval admits once |
| occurred_at | device time; `created_at` is server time |

`DENIED` is written by the server automatically on a blocklist hit. `TURNED_AWAY` is written when the guard refuses entry after an ASK, a decline or by choice.

### plate_read [tenant]
`gate_event_id` is **nullable** (a read happens before any event exists). `image_key` points to encrypted object storage under the prefix `building/{building_id}/` (sandbox buildings: `sandbox/{sandbox_id}/`). `delete_after` is set from retention. After deletion `image_key` is null and the row stays. `user_id` and `device_id` say who took the photo; `gate_event_id` is filled only for the same guard or phone, the same confirmed plate, and an event within 3 hours. A stored file starts with a version and the id of the secret that can open it.

### notification [tenant]
| Column | Rules |
|--------|-------|
| channel | `INBOX`,`EMAIL`,`SMS` (the enum may later gain `WHATSAPP`, `PUSH`) |
| recipient_address | email address or E.164 phone; masked in logs |
| body_rendered | exact text sent; used by the demo outbox viewer; blanked as soon as a message was really sent, otherwise after 30 days. Rows are created only by `queue_request_message` and `queue_pass_message` |
| status | `QUEUED`,`SENT`,`DELIVERED`,`FAILED`,`SUPPRESSED_DEMO` |
| send_after | lets the worker schedule SMS after the delay |
| read_at | inbox read marker |
| user_id, access_request_id, visitor_pass_id | each nullable; at least one of `user_id` or `recipient_address` is required |

### blocklist_entry [tenant], csv_import [tenant]
`csv_import` stores the dry-run result for 1 hour so the commit step applies exactly that set. `status`: `DRY_RUN`,`COMMITTED`,`EXPIRED`.

### audit_log [tenant scope, append-only]
`actor_kind`: `USER`,`DEVICE`,`SYSTEM`,`SUPPORT`. `detail` never holds secrets or full phone numbers. See 3.5.

## 3. Tenant isolation design

### 3.1 Database roles

| Role | Used by | Privileges |
|------|---------|------------|
| `app_migrate` | Migrations only | Owns all objects |
| `app_rw` | Web app | `NOBYPASSRLS`, not an owner. Normal DML on tenant tables. `INSERT, SELECT` only on `audit_log`. No `DELETE` on `organisation`, `building`, `sandbox`. Can execute the definer functions below |
| `app_worker` | Worker container only | Separate credentials. Cross-tenant by design (the only role with `BYPASSRLS`). Allowed to escalate and expire requests, delete retained data, delete sandboxes, and write audit rows. Cannot read password hashes |
| `app_definer` | Owns the SECURITY DEFINER functions | Minimal rights needed by each function |
| `audit_retention` | A scheduled job | The only role with `DELETE` on `audit_log`, and only for rows older than the retention period |
| `support_ro` | Nobody | Kept empty on purpose: the platform page uses one checked function instead (ADR-026) |

`rate_limit` (hashed name, end of the window, count) belongs to no tenant. No role can read or change it; four functions can.

### 3.2 Request context
At the start of every request the app opens a transaction and runs `set_config('app.user_id', ..., true)`, `app.building_id`, `app.company_id` (empty string for building-wide roles) and `app.role` (`building_manager`, `company_admin`, `guard`). The values come from the validated session, never from request input. For a user with several memberships the building is `session.active_building_id`.

Policy shape (example for `vehicle`):

```sql
CREATE POLICY tenant_vehicle ON vehicle
  USING (
    building_id = NULLIF(current_setting('app.building_id', true), '')::uuid
    AND (current_setting('app.role', true) <> 'company_admin'
         OR company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
  )
  WITH CHECK ( /* same expression */ );
```

`current_setting(..., true)` returns NULL when unset, so an unset context matches no rows instead of raising an error. `FORCE ROW LEVEL SECURITY` is enabled on every tenant table.

### 3.3 Paths that have no tenant context yet
These run through SECURITY DEFINER functions with a fixed `search_path`, returning only the columns needed:

| Path | Function | Returns |
|------|----------|---------|
| Login | `auth_lookup_user(email)` | user id, password hash, status, mfa flag, memberships summary |
| Approval link page and decision | `resolve_approval_token(token_hash)` | request id, building id, company id, recipient id, expiry, status. The app then sets the context to that building and company for the remaining work |
| Visitor pass page | `resolve_pass_token(token_hash)` | pass id, building id |
| Demo sandbox creation | `create_sandbox(ip_bucket)` | new sandbox id; seeds data as `app_definer` with fixed code |
| Worker jobs | run as `app_worker` | cross-tenant |

### 3.4 Prisma and pooling
Every database call goes through one wrapper (a Prisma client extension) that opens an interactive transaction, runs `set_config` with bound parameters, then the operation. The bare Prisma client is banned by a lint rule, and a CI test fails if any query runs without context. If a pooler is used it must be in transaction mode, which is compatible because the settings are transaction-local. A Stage 0 spike proves this before the schema work starts (ADR-003, ADR-004).

### 3.5 Audit log and deletion
`audit_log` has no foreign keys, so deleting a building or user never cascades into it. `app_rw` and `app_worker` can only insert and select. Sandbox audit rows are removed by the `audit_retention` job one day after the sandbox is deleted (a plain `building_id` match). Real-deployment audit rows follow the 24-month proposal in doc 05. Claim to be precise: "the application roles cannot modify or delete audit rows"; an owner or migration role still can, so production use of those is itself operationally controlled and logged outside the database. An optional later hardening is a hash chain over rows.

### 3.6 Test matrix
CI generates, for every tenant table and every role, attempts to read, insert, update and delete across company, building and sandbox boundaries, plus the unset-context case (must return no rows). Every cross-boundary attempt must fail.

## 4. Decision reason codes

| Code | Meaning |
|------|---------|
| BLOCKLISTED | Plate on blocklist |
| APPROVED_REQUEST | Valid approved request, unused and before `admit_until` |
| PASS_VALID | Visitor pass matched (company active, window valid, entries left) |
| REG_ACTIVE_OK | Registered, active, under limits |
| REG_OVER_LIMIT_WARN | Over company limit or building total, warn mode |
| REG_OVER_LIMIT_ASK | Over company limit or building total, block mode |
| REG_INACTIVE | Registered but inactive or company suspended |
| REG_EXPIRED | Registered but past valid-until |
| UNKNOWN_ASK | Unknown, approval required |
| UNKNOWN_FLAG | Unknown, admit and flag |
| MANUAL_REFUSAL | Guard refused entry |

## 5. Indexes (initial)

- `vehicle (building_id, plate_norm)` partial unique where active.
- `gate_event (building_id, occurred_at desc)`, `(building_id, plate_norm, occurred_at desc)`.
- `access_request (building_id, status, deadline_at)` and `(building_id, status, hard_deadline_at)` for the worker.
- `visitor_pass (building_id, code_hmac)` partial where status active.
- `approval_token (token_hash)` unique.
- `notification (status, send_after)` for the worker.
- `audit_log (building_id, at desc)`.
- `plate_read (delete_after)` where `image_key` is not null.
- `user (sandbox_id)`, `organisation (sandbox_id)`.

## 6. Occupancy and auto-close

A vehicle is inside when its latest event for the building is `IN`. The counter in `company_occupancy` is the fast path. For vehicles that legitimately stay overnight the auto-close rule only applies when a vehicle has been inside longer than `building.auto_close_hours`; the worker then **inserts a new `OUT` event with `result = AUTO_CLOSED`** (events are never updated) and decrements the counter. Buildings that allow overnight parking set a larger `auto_close_hours`; per-vehicle overnight permission is a later refinement.

## 7. Retention schedule (one job per class)

| Data class | Setting | Default | Owning job |
|------------|---------|---------|------------|
| Plate images | `building.photo_retention_days` | 30 (demo 7, capped by sandbox life) | `retention_images` hourly |
| Gate events | `building.event_retention_months` | 12 months | `retention_events` nightly |
| Visitor contact details | fixed | 90 days after `valid_to` | `retention_visitors` nightly |
| Notification bodies | fixed | 30 days | `retention_notifications` nightly |
| Vehicles | fixed | 90 days after deactivation | `retention_vehicles` nightly |
| CSV import staging | fixed | 1 hour | `retention_imports` every 10 minutes |
| Sessions, invitation, reset and approval links | fixed | 30 days after they end or are used | nightly |
| One-time codes | fixed | 1 day after they end | nightly |
| Closed requests, resolved sync issues | `building.event_retention_months` | 12 months. Open ones stay, and so does a request that a kept gate event points at | nightly |
| Audit log | fixed | 24 months (sandbox: 1 day after deletion) | `audit_retention` nightly |
| Sandboxes | `sandbox.expires_at`, `hard_expires_at` | 24 h idle, 72 h total | `sandbox_expiry` every 10 minutes: delete storage prefix first, then rows |
