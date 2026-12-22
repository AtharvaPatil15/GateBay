# apps/worker

Background jobs, run with `npm run worker` (connects as the worker role).

- Auto-close: a vehicle inside longer than the building's `auto_close_hours` gets a system exit (`AUTO_CLOSED`), every 10 minutes.
- Nightly occupancy recompute: creates missing counters, corrects drift against `vehicle_inside`, audits each correction.

Timeouts, escalation, retention and sandbox expiry jobs arrive with Stage 3 onward.
