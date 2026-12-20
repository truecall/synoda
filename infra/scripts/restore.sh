#!/usr/bin/env bash
# Restore a SYNODA PostgreSQL backup into the running Compose project.
# WARNING: destructive to current SYNODA database contents. Use explicit --yes.
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
INFRA_DIR="$ROOT_DIR/infra"
ENV_FILE="${SYNODA_ENV_FILE:-$INFRA_DIR/.env}"
COMPOSE_FILE="$INFRA_DIR/compose.yaml"

usage() {
  cat <<'EOF'
Usage: sudo ./infra/scripts/restore.sh /path/to/synoda-YYYYMMDDTHHMMSSZ.dump[.age] --yes

Stops api/worker/scheduler, restores the archive with pg_restore --clean --if-exists,
marks in-flight actions as unknown (never re-sends email automatically), then starts services.
Encrypted .age archives require BACKUP_AGE_IDENTITY=/path/to/age-identity in infra/.env.
EOF
}

[ $# -ge 2 ] || { usage >&2; exit 2; }
BACKUP_FILE="$1"
shift
CONFIRMED=0
for arg in "$@"; do
  case "$arg" in
    --yes) CONFIRMED=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "restore: unknown argument: $arg" >&2; usage >&2; exit 2 ;;
  esac
done
[ "$CONFIRMED" -eq 1 ] || { echo "restore: refusing without explicit --yes" >&2; usage >&2; exit 2; }
[ -f "$BACKUP_FILE" ] || { echo "restore: backup file not found: $BACKUP_FILE" >&2; exit 1; }
[ -f "$ENV_FILE" ] || { echo "restore: environment file not found: $ENV_FILE" >&2; exit 1; }

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
[ -n "${POSTGRES_USER:-}" ] && [ -n "${POSTGRES_DB:-}" ] || { echo "restore: POSTGRES_USER/POSTGRES_DB missing" >&2; exit 1; }

COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
TMP_PLAIN=""
cleanup() { [ -z "${TMP_PLAIN:-}" ] || rm -f -- "$TMP_PLAIN"; }
trap cleanup EXIT

SOURCE_ARCHIVE="$BACKUP_FILE"
case "$BACKUP_FILE" in
  *.age)
    [ -n "${BACKUP_AGE_IDENTITY:-}" ] || { echo "restore: BACKUP_AGE_IDENTITY is required for .age archive" >&2; exit 1; }
    [ -f "$BACKUP_AGE_IDENTITY" ] || { echo "restore: age identity not found: $BACKUP_AGE_IDENTITY" >&2; exit 1; }
    command -v age >/dev/null 2>&1 || { echo "restore: 'age' is not installed" >&2; exit 1; }
    mkdir -p -- "$INFRA_DIR/backups"
    TMP_PLAIN="$(mktemp "$INFRA_DIR/backups/.restore-XXXXXX.dump")"
    chmod 600 "$TMP_PLAIN"
    age --decrypt --identity "$BACKUP_AGE_IDENTITY" --output "$TMP_PLAIN" "$BACKUP_FILE"
    SOURCE_ARCHIVE="$TMP_PLAIN"
    ;;
esac

echo "restore: ensuring database container is running..."
"${COMPOSE[@]}" up -d --no-build db
for _ in $(seq 1 40); do
  if "${COMPOSE[@]}" exec -T db pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
"${COMPOSE[@]}" exec -T db pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null

echo "restore: stopping api/worker/scheduler..."
"${COMPOSE[@]}" stop worker scheduler api >/dev/null 2>&1 || true

echo "restore: restoring $BACKUP_FILE ..."
"${COMPOSE[@]}" exec -T db pg_restore \
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  --clean --if-exists --no-owner --no-privileges --exit-on-error --single-transaction \
  <"$SOURCE_ARCHIVE"

echo "restore: reconciling in-flight actions and jobs (no automatic resend)..."
"${COMPOSE[@]}" exec -T db psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null <<'SQL'
UPDATE action_requests
SET approval_state = 'unknown', updated_at = now()
WHERE approval_state = 'executing';
UPDATE tool_executions
SET state = 'unknown', completed_at = COALESCE(completed_at, now()),
    error = COALESCE(error, 'RESTORED_UNKNOWN: проверьте результат в исходной системе')
WHERE state = 'executing';
UPDATE jobs
SET state = 'queued', run_at = now(), locked_at = NULL, locked_by = NULL
WHERE state = 'running';
SQL

echo "restore: starting services..."
"${COMPOSE[@]}" up -d --no-build api worker scheduler web

echo "restore: done. Check: ${COMPOSE[*]} ps"
echo "Any action in state 'unknown' must be reconciled manually in the Approvals UI; SYNODA never re-sends it blindly."
