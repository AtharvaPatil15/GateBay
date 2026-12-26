#!/bin/sh
# Database backup into ./backups. Usage: sh deploy/scripts/backup.sh
set -eu
. deploy/scripts/lib.sh
umask 077
mkdir -p backups
printf '*\n' > backups/.gitignore   # a dump must never be committed
out="backups/gatebay-$(date -u +%Y%m%d-%H%M%S).dump"
db pg_dump -U postgres -Fc gatebay > "$out.tmp"
mv "$out.tmp" "$out"
# Keep the newest 14.
ls -1t backups/gatebay-*.dump | tail -n +15 | while IFS= read -r f; do rm -f "$f"; done
echo "$out"
