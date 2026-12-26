# GateBay end-to-end test scenarios

Business journeys that chain the detailed cases. Run them after the smoke set. Case ids refer to `GateBay-test-cases.md`.

| Id | Scenario | Flow | Pass condition | Cases |
|----|----------|------|----------------|-------|
| TS-01 | Morning shift | Guard signs in, 10 registered vehicles enter, 3 leave | Counter, inside list and log agree | AUTH-003, DEC-001, ENT-001, OVR-001 |
| TS-02 | New tenant onboarding | Manager adds a company, invites its admin, admin imports a CSV, guard admits one of the vehicles | A new company works end to end with no database edits | COMP-001, INV-002, CSV-001, DEC-001 |
| TS-03 | Unknown car approved by link | Guard asks, admin opens the email link on a phone and approves, guard lets in, car leaves and returns | Admitted once; the second visit needs a new request | REQ-001, APR-003, DEC-004 |
| TS-04 | Unknown car declined in Hindi | Guard uses Hindi, admin declines on the Hindi page, guard turns away | Both sides show Hindi; refusal logged | APR-013, APR-002, ENT-007, I18N-001 |
| TS-05 | Nobody answers | Request, escalation to manager, expiry, turn away | Correct states at each time, manager told once | TMO-001, TMO-002, NTF-002 |
| TS-06 | Visitor day | Admin creates a two-entry pass, visitor opens the link, two visits, third refused | Plate bound at first use; company bays unused | PASS-001, PASS-201, PASS-101, PASS-102, PASS-105 |
| TS-07 | Unwanted vehicle | Manager blocklists a plate that has an approval and a pass | Refused every way, each attempt logged | BLK-001, DEC-002, DEC-003 |
| TS-08 | Full building | Fill the total in WARN, switch to BLOCK, try registered, visitor and approved vehicles | Registered flagged then stopped; human decisions honoured | DEC-012, SET-001 |
| TS-09 | Network outage | Guard goes offline, records 5 events (one breaks a rule), reconnects, manager resolves | Nothing lost or doubled; the breach is visible | OFF-001, OFF-004, OFF-008, SYNC-001 |
| TS-10 | Lost gate phone | Manager revokes the device while it has queued events | Phone locked out; queued events handling noted | DEV-002, OFF-010 |
| TS-11 | Photo at the gate | Read a plate from a photo, fix it, decide; then stop the reader and repeat | Confirmed text decides; outage never blocks the guard | PHO-001, PHO-002, PHO-003 |
| TS-12 | Contract ends | Manager suspends a company with vehicles inside and open passes | No new admissions, exits still work | COMP-004, PASS-109, ENT-001 |
| TS-13 | Month-end audit | Manager filters the log, exports it, checks audit rows | Export matches screen; export itself audited | LOG-002, LOG-006, AUD-001 |
| TS-14 | Hostile user | Company admin tampers with ids, roles, CSRF and links | No cross-company read or write anywhere | RBAC-007, RBAC-008, RBAC-009, RBAC-005, APR-008 |
| TS-15 | Recruiter demo (Stage 5) | Stranger creates a sandbox and completes the unknown-car story | Under 2 minutes, no help | DEMO-001, DEMO-005, DEMO-007 |
