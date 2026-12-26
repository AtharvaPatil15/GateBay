#!/bin/sh
# Moves this server to one exact commit of main, and back again if the new version does not become healthy.
# Usage, from the repository root on the server:  sh deploy/scripts/deploy.sh FULL_COMMIT_ID
# The Deploy workflow runs this over SSH; it works the same by hand.
set -eu

healthy() {
  i=0
  while [ "$i" -lt "${HEALTH_TRIES:-30}" ]; do
    if dc exec -T web node deploy/scripts/healthcheck.mjs web &&
      dc exec -T worker node deploy/scripts/healthcheck.mjs worker; then
      return 0
    fi
    i=$((i + 1))
    sleep "${HEALTH_PAUSE:-5}"
  done
  return 1
}
start() { dc up -d --build && healthy; }

# Everything is inside a function because the checkout below replaces this file while it runs.
main() {
  commit="${1:-}"
  echo "$commit" | grep -Eq '^[0-9a-f]{40}$' || { echo "Give the full 40-character commit id" >&2; exit 1; }
  . deploy/scripts/lib.sh
  [ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "The server has local changes; not deploying." >&2; exit 1; }
  git fetch --quiet origin main
  git merge-base --is-ancestor "$commit" origin/main || { echo "$commit is not on main" >&2; exit 1; }
  before="$(git rev-parse HEAD)"

  backup="$(sh deploy/scripts/backup.sh)"
  echo "Backup: $backup"
  git checkout --quiet --detach "$commit"
  if start; then
    echo "DEPLOYED $commit"
    exit 0
  fi

  echo "$commit is not healthy. Going back to $before." >&2
  dc logs --tail 50 setup web worker >&2 || true
  git checkout --quiet --detach "$before"
  if start; then echo "ROLLED BACK to $before" >&2; else echo "ROLLBACK IS NOT HEALTHY EITHER: look at the server now" >&2; fi
  if ! git diff --quiet "$before" "$commit" -- db/migrations; then
    # Restoring loses what was written since the backup, so a person decides.
    echo "The database was changed and was not put back. If the old version misbehaves: sh deploy/scripts/restore.sh $backup --yes" >&2
  fi
  exit 1
}
main "$@"
