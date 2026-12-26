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
# Keeps the worker's database accounts out of the web process by accident only: both run as the same user, so code
# running inside the web process could still read them from /proc. docker-compose.prod.yml separates the two properly.
# Accepted here because this setup is for the demo, which holds invented data only (docs/free-hosting.md).
unset DATABASE_URL_WORKER DATABASE_URL_AUDIT_RETENTION
cd apps/web && exec node ../../node_modules/next/dist/bin/next start
