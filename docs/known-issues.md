# Known issues in the planning documents

Found while implementing. Each entry says where, what, and how it was handled. Code follows the decision log; where a document and the code disagree, the document is wrong until the owner decides otherwise.

| # | Where | Issue | Handling |
|---|-------|-------|----------|
| 1 | Doc 03 section 3.3 | Lists four paths with no tenant context. A session cookie and a device key also have to be resolved before any context exists, and invitations and password reset have no table. | Added `resolve_session`, `resolve_device`, `resolve_auth_token` and table `auth_token` (ADR-014). |
| 2 | Doc 03 section 3.1 | `app_worker` is `BYPASSRLS` but "cannot read password hashes". A bypassing role is still bound by column privileges, so both hold. | Column-level `SELECT` without `password_hash` (ADR-014), tested. |
| 3 | Doc 03 data dictionary | `user.status` has no listed values. | `INVITED`, `ACTIVE`, `DISABLED` (ADR-014). |
| 4 | Doc 03 | There is no building-level occupancy counter, but `total_bays` is enforced "for the building total" (rule order in doc 02). | Resolved by ADR-016: new `building_occupancy` counter, locked first. Also, the rule order is in PRD FR-10, not doc 02. |
| 5 | Doc 03 | `organisation.sandbox_id` is described as "not unique" and "one organisation per sandbox, enforced by a unique index" in the same sentence. | Implemented as a unique index (one per sandbox). |
| 6 | Doc 03 vs doc 04 | `guard_device` says guards sign in with a password or a per-guard PIN ("Proposed: password"). | Password for now. Open until the owner decides. |
| 7 | Docs 02, 04, 09 | The `gate` and `requests` modules appear to depend on each other (flagged during the planning review, not yet re-checked against the module list). | Resolved by ADR-016: one-way dependency, gate reads requests, requests never imports gate. Doc 02 module table updated. |
| 8 | ADR-010 vs ADR-003 | Flagged during the planning review as inconsistent; not yet analysed in detail. | Open. Revisit when the auth work starts, since it touches both. |
| 9 | Doc 08 vs HANDOFF | Doc 08 says Stage 0 "deploys to staging". HANDOFF says local only until the owner sets a budget. | HANDOFF wins. Staging deploy is not done. |
| 10 | Stage 1 code | `visitor_pass`, `access_request` and `approval_token` have no write path for the web role yet. | Deliberate (ADR-015). Stage 3 adds definer functions for each state change. |
| 11 | Doc 03 vehicle | Deactivating a vehicle keeps no timestamp, so a retention rule cannot tell how long it has been inactive. | Open. May need a `deactivated_at` column before Stage 5 retention. |
| 12 | Stage 1 throttle | Sign-in throttling is per server process (memory). Two instances would each allow the full limit. | Open until Stage 5 moves it to the database. |
| 13 | Platform admin | The platform admin sees every building but no page exists for them, and their actions are not yet audited per building. | Open for Stage 6 (platform console). |
| 14 | Web app | No Dockerfile or container build step for `apps/web`; `next build` passes locally. | Open; add with the staging work once the owner sets a budget. |
| 15 | Stage 1 throttle | With no trusted client address (`TRUSTED_PROXY` unset) every sign-in shares one ceiling of 600 failed attempts per 15 minutes; a flood that size pauses sign-ins for everyone until the window passes. Reviewers disagreed on skip versus shared ceiling. | Accepted for local and demo use. Production sets `TRUSTED_PROXY=true` behind a proxy that overwrites X-Forwarded-For, giving per-client limits. Revisit in Stage 5 with the database-backed throttle. |
| 16 | Stage 1 membership | A building manager can delete a membership or move a company admin to another company in their own building directly in SQL, with no audit row. | Open. Moved to Stage 3 with the other definer functions. |
| 17 | Stage 1 guard sessions | A guard session is tied to a device only at sign-in. A stolen cookie works from another browser until it expires (12 hours) or the manager revokes the device. | Open for Stage 5 (bind the session to a device proof). |
| 18 | Stage 1 invitations | `invite` answers `email_unavailable` for any address that already has an account, which reveals that it exists. Only managers can call it. | Accepted for now. |
| 19 | Stage 1 vehicles | A suspended company can still add vehicles; a company admin learns that a plate is taken by someone else (`plate_in_use`). | Decided in ADR-016: a company admin cannot add vehicles while the company is suspended (a manager can); the `plate_in_use` message names no company and is accepted because FR-7 needs it. |
| 20 | Dev outbox | `/dev/outbox` has no sign-in and lists codes and links; it is 404 in production and the dev server listens on 127.0.0.1 only. | Accepted for local development. |

| 21 | Stage 2 offline sync | A revoked device is rejected on every request, so the events it queued cannot reach the server to be quarantined (PRD FR-3, FR-13). | Open. Needs a device-key-only upload path that stores events as `gate_sync_issue` rows of kind `REVOKED_DEVICE` and nothing else. Built with the offline sync. |
