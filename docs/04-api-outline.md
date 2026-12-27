# 04 · API outline

Base path `/api/v1`. JSON only. Authentication by httpOnly session cookie, except the public token endpoints marked **token**. Every state-changing request needs a CSRF token header. Roles: PA platform_admin, BM building_manager, CA company_admin, G guard.

## Error format

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "Plate format is not valid", "field": "plate" } }
```

Codes: `UNAUTHENTICATED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404, also used when a record belongs to another tenant, so existence is not revealed), `VALIDATION_FAILED` (422), `CONFLICT` (409), `RATE_LIMITED` (429), `TOKEN_INVALID` (410 for used or expired tokens), `INTERNAL` (500).

## Endpoints

### Auth
| Method and path | Roles | Notes |
|-----------------|-------|-------|
| POST `/auth/login` | public | Email and password; returns whether a second step is needed. Rate limited per account and IP |
| POST `/auth/verify-code` | partial session | One-time code; creates the full session |
| POST `/auth/logout` | any | Ends current session |
| POST `/auth/revoke-all` | any | Ends all of the user's sessions |
| POST `/devices/register` | BM | Returns the device key once |
| DELETE `/devices/{id}` | BM | Revokes device |

### Accounts, onboarding and administration
| Method and path | Roles | Notes |
|-----------------|-------|-------|
| POST `/invitations` | PA (managers), BM (admins, guards) | Single-use expiring email link |
| POST `/invitations/{token}/accept` | token | Sets password, starts second-step enrolment |
| POST `/auth/password-reset` and `/auth/password-reset/confirm` | public / token | Uniform response whether or not the email exists; revokes all sessions on success |
| GET/DELETE `/auth/sessions`, `/auth/sessions/{id}` | any | List and revoke own sessions |
| GET/POST/PATCH `/companies`, `/gates`, `/memberships` | BM | Bay limits, status, gates, roles. Cannot grant `platform_admin` |
| POST `/building/switch` | any | Changes `active_building_id` after checking memberships |
| GET `/devices` | BM | Lists devices and last use |

### Vehicles
| Method and path | Roles | Notes |
|-----------------|-------|-------|
| GET `/vehicles` | CA (own company), BM | Filters: status, search by plate |
| POST `/vehicles` | CA, BM | Normalises plate; 409 if active duplicate in building |
| PATCH `/vehicles/{id}` | CA, BM | |
| POST `/vehicles/import?dryRun=true` | CA, BM | CSV; returns accepted, rejected, duplicates with reasons |
| POST `/vehicles/import/{importId}/commit` | CA, BM | Commits a prior dry run, unchanged |

### Gate
| Method and path | Roles | Notes |
|-----------------|-------|-------|
| POST `/gate/lookup` | G | Body: plate (confirmed), optional pass token or code, optional request id. Returns an advisory decision, reason code, vehicle summary, company usage. Writes no gate event except a server-written `DENIED` event on a blocklist hit |
| POST `/gate/plate-read` | G | Multipart image. Returns candidates and confidence. Image type verified by signature, max 3 MB |
| POST `/gate/events` | G | Body: clientEventId, direction, plate, claimed basis (vehicleId, passId or requestId, optional). The server ignores any `flagged` value, re-runs the decision rules inside the transaction with `SELECT ... FOR UPDATE` on the company occupancy row, validates the basis (pass ACTIVE and in window, request APPROVED, unused, before `admit_until`), computes `flagged` and writes the event. Idempotent on clientEventId |
| POST `/gate/events/batch` | G | Offline sync, ordered, returns per-item status (`accepted`, `accepted_flagged`, `duplicate`, `rejected_old`, `quarantined`) |
| POST `/gate/refusals` | G | Records a turned-away vehicle with a reason |
| GET `/gate/inside` | G, BM | Vehicles currently inside |

### Access requests
| Method and path | Roles | Notes |
|-----------------|-------|-------|
| POST `/requests` | G | plate, companyId, purpose. Returns request with deadline |
| GET `/requests` | CA (own), BM, G (own) | Filter by status |
| POST `/requests/{id}/decision` | CA (own company), BM | approve or decline, optional note |
| POST `/requests/{id}/cancel` | G | While PENDING or ESCALATED |
| POST `/requests/{id}/revoke` | BM | Reverses an APPROVED request that has not been used |
| GET `/requests/{id}/stream` | G | Server-sent events; polling fallback `GET /requests/{id}` |
| GET `/r/{token}` **token** | public | Approval page data. **Never changes state**, so email and SMS link scanners cannot consume the token. Response sets `Referrer-Policy: no-referrer` and `Cache-Control: no-store` |
| POST `/r/{token}/decision` **token** | public | Approve or decline after an explicit confirm tap. The token is marked used inside the same conditional update that changes the request state |

### Visitor passes
| Method and path | Roles | Notes |
|-----------------|-------|-------|
| POST `/passes` | CA, BM | Searches for an existing pass first and returns it with `existing: true` if found |
| GET `/passes` | CA, BM | |
| POST `/passes/{id}/revoke` | CA, BM | |
| GET `/p/{token}` **token** | public | Pass page data (QR payload and code). No personal data beyond first name |
| POST `/gate/pass-check` | G | Body: token from QR or six-digit code, plate (required at the gate; binds a plate-less pass at first check-in). Returns decision |

### Building console
| Method and path | Roles | Notes |
|-----------------|-------|-------|
| GET `/building/overview` | BM | Inside, per-company usage, waiting requests, overstays |
| GET `/building/log` | BM, CA (own) | Filters; cursor pagination |
| GET `/building/log.csv` | BM, CA (own) | Streamed. Neutralises spreadsheet formulas in cell values |
| GET/PATCH `/building/settings` | BM | Validates ranges |
| GET/POST/DELETE `/blocklist` | BM | |
| GET `/notifications` | any | The user's inbox; mark read endpoint included |
| GET `/audit` | BM | Read only, filtered |

### Demo and platform
| Method and path | Roles | Notes |
|-----------------|-------|-------|
| GET `/api/demo/challenge`, POST `/api/demo/sandboxes` | public | Requires a completed proof-of-work or interaction token, or an owner-issued invitation token. Rate limited per client bucket. Sets a sandbox session |
| POST `/demo/switch-role` | sandbox user | (Built as a server action on the role buttons.) Body: role only. The sandbox comes from the session, never from the path or body. Rotates the session |
| GET `/demo/outbox` | sandbox user | Messages that would have been sent (from `notification.body_rendered`) |
| POST `/demo/reset` | sandbox user | Re-seed the caller's own sandbox |
| `/platform` (page) | PA | List of real buildings, create one with its first gate and manager, invite a manager. No tenant data. Every change audited as SUPPORT with the building; viewing the list is not audited |
| POST `/platform/buildings` | PA | Creates a building and invites its first manager |
| POST `/platform/demo/invitations` | PA | Creates owner invitation links for the reserved sandbox pool |
| POST `/platform/demo/pause` | PA | Stops new sandbox creation |
| GET `/health` | public | Status of app, database, worker heartbeat, reader |

## Rules that apply to all endpoints

1. Authorisation is checked before any data lookup; row level security is the second layer.
2. Public token endpoints return the same response shape for invalid, used and expired tokens except the status code, and are rate limited per IP.
3. Plate input is normalised and validated in one shared function used by the API, the CSV importer and the tests.
4. Lists are cursor paginated with a maximum page size of 100.
5. An OpenAPI file is generated from the validation schemas and published with the docs, so documentation cannot drift from code.
