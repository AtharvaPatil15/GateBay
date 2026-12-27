#!/bin/sh
# Writes .env.production from the example with strong random secrets. Never overwrites an existing file.
# Usage, from the repository root:  sh deploy/scripts/make-env.sh [output-file]
set -eu
out="${1:-.env.production}"
[ -e "$out" ] && { echo "$out already exists; not touching it." >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl is needed" >&2; exit 1; }
umask 077
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    APP_SECRET= | READER_SECRET= | *_PASSWORD=) printf '%s%s\n' "$line" "$(openssl rand -hex 32)" ;;
    *) printf '%s\n' "$line" ;;
  esac
done < .env.production.example > "$out"
echo "Wrote $out. Now set SITE_ADDRESS, APP_URL and DEMO_CONTACT in it."
