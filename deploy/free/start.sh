#!/bin/sh
# Free hosting: the web app and the worker in one small container (docs/free-hosting.md).
# Memory is tight (512 MB), so each process gets a fixed share of it.
set -u
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=160}"
(
  # The worker has to come back by itself: nothing else watches it here.
  while :; do
    node --import tsx apps/worker/src/main.ts
    echo "worker: stopped, starting again in 10 seconds" >&2
    sleep 10
  done
) &
# The web process never needs the worker's database accounts.
unset DATABASE_URL_WORKER DATABASE_URL_AUDIT_RETENTION
cd apps/web && exec node ../../node_modules/next/dist/bin/next start
