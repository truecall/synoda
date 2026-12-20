#!/usr/bin/env bash
# Daily logical PostgreSQL backup for SYNODA.
# Run on the host as root (systemd timer installed by infra/deploy.sh).
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
INFRA_DIR="$ROOT_DIR/infra"
ENV_FILE="${SYNODA_ENV_FILE:-$INFRA_DIR/.env}"
COMPOSE_FILE="$INFRA_DIR/compose.yaml"

fail() {
  echo "backup: $*" >&2
  exit 1
}

[ -f "$ENV_FILE" ] || fail "environment file not found: $ENV_FILE"
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

[ -n "${POSTGRES_USER:-}" ] && [ -n "${POSTGRES_DB:-}" ] || fail "POSTGRES_USER/POSTGRES_DB are not set in $ENV_FILE"

BACKUP_DIR_INPUT="${BACKUP_DIR:-./backups}"
case "$BACKUP_DIR_INPUT" in
  /*) BACKUP_DIR="$BACKUP_DIR_INPUT" ;;
  *) BACKUP_DIR="$INFRA_DIR/${BACKUP_DIR_INPUT#./}" ;;
esac
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
case "$RETENTION_DAYS" in
  ''|*[!0-9]*) fail "BACKUP_RETENTION_DAYS must be a positive integer" ;;
esac
[ "$RETENTION_DAYS" -ge 1 ] || fail "BACKUP_RETENTION_DAYS must be at least 1"
case "$BACKUP_DIR" in
  ''|'/'|'/root'|'/home'|'/var'|'/etc') fail "refusing unsafe BACKUP_DIR: $BACKUP_DIR" ;;
esac

umask 077
mkdir -p -- "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true
exec 9>"$BACKUP_DIR/.backup.lock"
if command -v flock >/dev/null 2>&1; then
  flock -n 9 || { echo "backup: another backup is already running" >&2; exit 0; }
fi

COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP_FILE="$(mktemp "$BACKUP_DIR/.synoda-$STAMP-XXXXXX.partial")"
cleanup() { rm -f -- "$TMP_FILE" "${TMP_PLAIN:-}"; }
trap cleanup EXIT

echo "backup: dumping database '$POSTGRES_DB' (UTC $STAMP)..."
"${COMPOSE[@]}" exec -T db pg_dump \
  -U "$POSTGRES_USER" \
  -d "$POSTGRES_DB" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --no-password >"$TMP_FILE"

# A dump smaller than a few hundred bytes is not a usable PostgreSQL archive.
if [ "$(wc -c <"$TMP_FILE")" -lt 512 ]; then
  fail "pg_dump produced an unexpectedly small archive"
fi
# pg_restore --list validates the archive TOC before rotation/copying.
"${COMPOSE[@]}" exec -T db pg_restore --list <"$TMP_FILE" >/dev/null

FINAL_FILE="$BACKUP_DIR/synoda-$STAMP.dump"
if [ -n "${BACKUP_AGE_RECIPIENT:-}" ]; then
  command -v age >/dev/null 2>&1 || fail "BACKUP_AGE_RECIPIENT is set but 'age' is not installed (apt-get install age)"
  FINAL_FILE="$BACKUP_DIR/synoda-$STAMP.dump.age"
  age --recipient "$BACKUP_AGE_RECIPIENT" --output "$FINAL_FILE" "$TMP_FILE"
  rm -f -- "$TMP_FILE"
else
  mv -- "$TMP_FILE" "$FINAL_FILE"
fi
chmod 600 "$FINAL_FILE"

if [ -n "${BACKUP_REMOTE:-}" ]; then
  command -v rclone >/dev/null 2>&1 || fail "BACKUP_REMOTE is set but rclone is not installed"
  rclone copy --no-traverse "$FINAL_FILE" "$BACKUP_REMOTE"
  echo "backup: copied to remote: $BACKUP_REMOTE"
fi

# Remove old archives, keeping the retention window. Never touches .lock or partial files.
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'synoda-*.dump' -o -name 'synoda-*.dump.age' \) \
  -mtime +"$RETENTION_DAYS" -delete

echo "backup: OK $(du -h "$FINAL_FILE" | cut -f1) $FINAL_FILE"
