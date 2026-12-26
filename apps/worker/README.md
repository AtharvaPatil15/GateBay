# apps/worker

Background jobs, run with `npm run worker` (connects as the worker role).

- Auto-close: a vehicle inside longer than the building's `auto_close_hours` gets a system exit (`AUTO_CLOSED`), every 10 minutes.
- Nightly occupancy recompute: creates missing counters, corrects drift against `vehicle_inside`, audits each correction.

- Timeouts (every 15 s): a pending request becomes `ESCALATED` at its deadline and the building managers are told; an unanswered one becomes `EXPIRED` at the hard deadline.
- Messages (every 10 s): sends what is due through the fake transports (nothing leaves the machine), cancels messages about answered requests, and moves an SMS forward when the email fails for good.
  A message is claimed for five minutes, sent with no transaction open, and its result recorded on its own. A worker that dies in between leaves the message to the next run, so it is sent at least once.
- Retention (nightly, periods in `packages/db/src/retention.ts`), staged imports and demo sandbox expiry (every 10 minutes).

A job never overlaps itself. It logs a line only when it changed something, or when it failed: the error's name, code and message, with anything that may be a value cut out. On SIGTERM the worker starts nothing new and waits up to 10 seconds for running jobs, so give its container a longer grace period than that.

Plate photos: every hour the worker deletes stored photos whose `delete_after` has passed (object first, then the key). It needs `APP_SECRET` and `IMAGE_DIR` in the environment, the same as the web app.
