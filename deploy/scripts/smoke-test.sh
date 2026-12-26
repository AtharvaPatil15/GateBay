#!/bin/sh
# Proves an image works before it is used: a new database, roles, migrations, then web and worker with the same commands
# and health checks as docker-compose.prod.yml. Publishes no ports and removes everything it started.
# Usage: sh deploy/scripts/smoke-test.sh IMAGE
set -eu
image="${1:?usage: smoke-test.sh IMAGE}"
name="${SMOKE_NAME:-gatebay-smoke}"
pass=smoke-test-only-0123456789
secret=smoke-test-only-0123456789abcdef0123456789
url() { echo "postgresql://$1:$pass@$name-db:5432/gatebay"; }

clean() {
  code=$?
  if [ "$code" -ne 0 ]; then
    for part in web worker; do docker logs --tail 40 "$name-$part" 2>&1 || true; done
  fi
  docker rm -f "$name-web" "$name-worker" "$name-db" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
  exit "$code"
}
trap clean EXIT

# Waits up to 60 seconds for a command to succeed.
wait_for() {
  what="$1"
  shift
  i=0
  until "$@" >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || { echo "$what did not become ready" >&2; exit 1; }
    sleep 1
  done
  echo "$what is ready"
}

docker network create "$name" >/dev/null
docker run -d --name "$name-db" --network "$name" -e POSTGRES_DB=gatebay -e POSTGRES_PASSWORD="$pass" \
  postgres:17-alpine >/dev/null
wait_for database docker exec "$name-db" pg_isready -h 127.0.0.1 -U postgres -d gatebay

docker run --rm --network "$name" -e DATABASE_URL_ADMIN="$(url postgres)" -e DATABASE_URL_MIGRATE="$(url app_migrate)" \
  -e DB_MIGRATE_PASSWORD="$pass" -e DB_APP_PASSWORD="$pass" -e DB_WORKER_PASSWORD="$pass" -e DB_AUDIT_PASSWORD="$pass" \
  "$image" sh -c 'node deploy/scripts/setup-db.mjs && npm run db:migrate'

docker run -d --init --name "$name-web" --network "$name" -e DATABASE_URL_APP="$(url app_rw)" -e APP_SECRET="$secret" \
  -e APP_URL=https://smoke.example.com -e NOTIFY_MODE=fake -e TRUSTED_PROXY=true -e DEMO_MODE=true \
  -e IMAGE_DIR=/data/images "$image" >/dev/null
docker run -d --init --name "$name-worker" --network "$name" -e DATABASE_URL_WORKER="$(url app_worker)" \
  -e DATABASE_URL_AUDIT_RETENTION="$(url audit_retention)" -e APP_SECRET="$secret" \
  -e APP_URL=https://smoke.example.com -e IMAGE_DIR=/data/images \
  "$image" node --import tsx apps/worker/src/main.ts >/dev/null
wait_for web docker exec "$name-web" node deploy/scripts/healthcheck.mjs web
wait_for worker docker exec "$name-worker" node deploy/scripts/healthcheck.mjs worker

# The operator commands in the guide run in this image too.
docker run --rm --network "$name" -e DATABASE_URL_MIGRATE="$(url app_migrate)" -e APP_SECRET="$secret" \
  -e APP_URL=https://smoke.example.com "$image" npm run --silent demo:pause -- status
echo "SMOKE TEST PASSED: $image"
