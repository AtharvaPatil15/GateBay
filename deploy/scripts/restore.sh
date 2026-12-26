#!/bin/sh
# Replaces the whole database with a backup. Usage: sh deploy/scripts/restore.sh backups/FILE.dump --yes
set -eu
. deploy/scripts/lib.sh
[ -f "${1:-}" ] && [ "${2:-}" = "--yes" ] || { echo "Usage: $0 backups/FILE.dump --yes  (ERASES the current database)" >&2; exit 1; }
dc stop web worker
db dropdb -U postgres --force gatebay
db createdb -U postgres gatebay
# Roles and database-level grants are not inside a dump: create them first, then load, then migrate.
dc run --rm setup node deploy/scripts/setup-db.mjs
db pg_restore -U postgres -d gatebay --clean --if-exists --exit-on-error < "$1"
dc up -d
echo "Restored $1"
