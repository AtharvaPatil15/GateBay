# Incident notes template

Copy this file to `docs/incidents/YYYY-MM-DD-short-name.md` and fill it in while the incident is open, not afterwards.

## What happened
One or two plain sentences.

## When
- Started (and how we know):
- Noticed (by whom or what alert):
- Resolved:

## Impact
Who or what was affected, how many sandboxes, buildings or requests, and whether any data was seen by someone who should not have seen it. Say "none" only if you checked.

## Cause
What actually went wrong. Separate the trigger from the underlying weakness.

## Fix
What was changed to stop it, with the commit.

## What stops it happening again
A test, a check or an alert, and who adds it. If nothing changes, say why.

## Timeline
| Time | Event |
| --- | --- |

---

## Alerts to set up when a host exists

| Signal | Where it comes from | Fire when |
| --- | --- | --- |
| App or database down | `GET /api/health` returns 503 or no answer | two failures in a row, one minute apart |
| Worker stopped | `/api/health` `worker` is `stale` | for more than 5 minutes |
| Error rate | count of `api error` log lines | more than 20 in 5 minutes |
| Sandbox count near cap | `/api/health` `sandboxes` against `DEMO_MAX_SANDBOXES` | above 80 percent |
| Reader down | `/api/health` `reader` is not `ok` | for more than 5 minutes (guards fall back to typing) |
| Spend near budget | the host's billing alert | at 80 percent of the monthly budget |
