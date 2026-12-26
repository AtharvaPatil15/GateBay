# Shared by the backup scripts. Run them from the repository root.
ENV_FILE="${ENV_FILE:-.env.production}"
[ -f "$ENV_FILE" ] || { echo "$ENV_FILE not found (run from the repository root)" >&2; exit 1; }
dc() { docker compose --env-file "$ENV_FILE" -f deploy/docker-compose.prod.yml "$@"; }
# Runs a program inside the database container. MSYS_NO_PATHCONV keeps Git Bash on Windows from rewriting paths.
db() { MSYS_NO_PATHCONV=1 dc exec -T postgres "$@"; }
