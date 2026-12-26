#!/bin/sh
# Moves this server to one exact commit of main, and back again if the new version does not become healthy.
# Usage, from the repository root on the server:  sh deploy/scripts/deploy.sh FULL_COMMIT_ID [--rollback]
# An older commit than the running one is refused unless --rollback is given.
# The Deploy workflow runs this over SSH; it works the same by hand. Its output can end up in a public log, so build and
# container output goes to a private file on this server and only the path is printed.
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
start() { { dc up -d --build && healthy; } >> "$log" 2>&1; }

# Everything is inside a function because the checkout below replaces this file while it runs.
main() {
  commit="${1:-}"
  echo "$commit" | grep -Eq '^[0-9a-f]{40}$' || { echo "Give the full 40-character commit id" >&2; exit 1; }
  . deploy/scripts/lib.sh
  [ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "The server has local changes; not deploying." >&2; exit 1; }
  git fetch --quiet origin main
  git merge-base --is-ancestor "$commit" origin/main || { echo "$commit is not on main" >&2; exit 1; }
  before="$(git rev-parse HEAD)"
  if [ "$commit" != "$before" ] && [ "${2:-}" != "--rollback" ] && git merge-base --is-ancestor "$commit" "$before"; then
    echo "$commit is older than the running $before. To go back on purpose, add --rollback." >&2
    exit 1
  fi

  log="deploy-logs/$(date -u +%Y%m%d-%H%M%S)-$commit.log"
  # In brackets: this umask must not reach the checkout, or the app could not read its own files in the image.
  (umask 077 && mkdir -p deploy-logs && : > "$log")
  backup="$(sh deploy/scripts/backup.sh)"
  echo "Backup: $backup"
  echo "Log on the server: $log"
  git checkout --quiet --detach "$commit"
  if start; then
    echo "DEPLOYED $commit"
    exit 0
  fi

  dc logs --tail 200 setup web worker >> "$log" 2>&1 || true
  git checkout --quiet --detach "$before"
  if start; then
    echo "$commit was not healthy. ROLLED BACK to $before" >&2
  elif healthy >> "$log" 2>&1; then
    # A migration that failed half way blocks setup, so the old containers were never replaced and still answer.
    echo "$commit failed to start. $before is still running, but the next start is blocked: see 'A migration failed' in docs/deployment.md" >&2
  else
    echo "$commit was not healthy, and $before is not healthy either: look at the server now" >&2
  fi
  if ! git diff --quiet "$before" "$commit" -- db/migrations; then
    # Restoring loses what was written since the backup, so a person decides.
    echo "The database was changed and was not put back. If the old version misbehaves: sh deploy/scripts/restore.sh $backup --yes" >&2
  fi
  exit 1
}
main "$@"
