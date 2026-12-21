# 11 · Independent review log

One independent review pass was run on documents 00 to 10 by a reviewer with no prior context. It is recorded here with the disposition of every finding. No second review pass has been run; the fixes below are verified only by reading and by the Mermaid render check, not by an independent re-review.

| ID | Severity | Finding (short) | Disposition | Where |
|----|----------|-----------------|-------------|-------|
| C1 | Critical | RLS had no path for worker, token pages, login, sandbox creation; policy text would error | Fixed: roles, definer functions, `NULLIF(current_setting(..., true))`, `app.role`, multi-building rule | 03 §3 |
| H1 | High | Approval token had no storage; GET could burn it via link scanners | Fixed: `approval_token` table, GET never changes state | 03, 04, 05 T22 |
| H2 | High | Sandbox cascade vs append-only audit log | Fixed: audit has no FKs, separate retention role | 03 §3.5 |
| H3 | High | Client-sent flags; bay-limit race | Fixed: server recompute with row lock, FR-10a | 01, 04, 05 T26 |
| H4 | High | `plate_read` and occupancy outside RLS | Fixed: both tenant tables, nullable event link | 03 |
| H5 | High | No phone, contact, body or read columns | Fixed | 03 |
| H6 | High | Sandbox deletion left users and images | Fixed: `user.sandbox_id`, storage prefix delete first | 03 §7, 06 |
| H7 | High | Weak demo abuse limits | Fixed: numbers, trusted proxy, /64 buckets, proof of work, reserved pool, preset text | 01 DEMO-5, DEMO-9, 05 |
| H8 | High | Decision order incomplete | Fixed: full ordered rules, building total, what counts, plate-less pass | 01 FR-10, 03 |
| H9 | High | State machine gaps | Fixed: CANCELLED, REVOKED, hard deadline, index | 01 FR-16, 02 §4, 03 |
| H10 | High | Prisma and RLS deferred | Fixed: decided now, spike in Stage 0, fallback | 10 ADR-003, 08 |
| M1 | Medium | ERD cardinalities and missing links | Fixed; Mermaid render checked | 03 |
| M2 | Medium | Device sessions, guard login | Fixed | 03 |
| M3 | Medium | Channel fallback logic | Fixed: parallel inbox and email, delayed SMS | 01 FR-15, FR-30, 02 §5 |
| M4 | Medium | Retention contradictions | Fixed: one table, one job per class | 03 §7 |
| M5 | Medium | Token leakage in URLs and logs | Fixed | 04, 05 T23 |
| M6 | Medium | Offline policy undefined | Fixed | 01 FR-13, 02 §3.3 |
| M7 | Medium | Auto-close wrong for overnight | Fixed: threshold, new OUT event | 01 FR-12, 03 §6 |
| M8 | Medium | Refusals and audit scope | Fixed | 01 FR-11, FR-32 |
| M9 | Medium | Demo vs identity rules | Fixed: DEMO-8, T21 | 01, 05 |
| M10 | Medium | Missing flows (invites, reset, CRUD) | Fixed in PRD and API; screens still to design | 01, 04 |
| M11 | Medium | No traceability | Fixed: matrix | 07 §6 |
| M12 | Medium | Decompression bombs, server-side strip | Fixed | 02 §3.2, 05 T9, T24 |
| L1 to L8 | Low | Stage refs, timing, module cycle, roadmap order, code hashing, CSV characters, overclaim, user count | Fixed | various |
| F1 | Low | No reserved Indian phone range | Fixed: deliberately invalid numbers; **Verify** rule | 06 |
| F2 | Low | GDPR terms used for an Indian law | Fixed: Data Fiduciary and Data Processor; **Verify** with a lawyer | 05 §4 |
| F4 | Low | Nonce CSP forces dynamic rendering | Accepted cost, noted | 10 ADR-003, 05 |

Open items that need the owner or build-time checks: final name, hosting provider and budget (ADR-009), plate reader engine licence and accuracy (ADR-007), SMS and email providers and India sender rules (ADR-005), any real-deployment legal review.
