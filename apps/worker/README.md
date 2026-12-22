# apps/worker

Background jobs, run with `npm run worker` (connects as the worker role).

- Auto-close: a vehicle inside longer than the building's `auto_close_hours` gets a system exit (`AUTO_CLOSED`), every 10 minutes.
- Nightly occupancy recompute: creates missing counters, corrects drift against `vehicle_inside`, audits each correction.

- Timeouts (every 15 s): a pending request becomes `ESCALATED` at its deadline and the building managers are told; an unanswered one becomes `EXPIRED` at the hard deadline.
- Messages (every 10 s): sends what is due through the fake transports (nothing leaves the machine), cancels messages about answered requests, and moves an SMS forward when the email fails for good.

Retention and sandbox expiry jobs arrive with Stage 5.

Plate photos: every hour the worker deletes stored photos whose `delete_after` has passed (object first, then the key). It needs `APP_SECRET` and `IMAGE_DIR` in the environment, the same as the web app.
