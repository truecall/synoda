#!/usr/bin/env bash
# SYNODA deployment for Debian 13 (trixie) with Docker Engine + Compose plugin.
# Usage: sudo ./infra/deploy.sh
# Safe to re-run: existing infra/.env secrets and data volumes are never overwritten.
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
INFRA_DIR="$ROOT_DIR/infra"
ENV_FILE="${SYNODA_ENV_FILE:-$INFRA_DIR/.env}"
COMPOSE_FILE="$INFRA_DIR/compose.yaml"

say()  { printf '\n\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWARNING:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

quote_env() {
  local value="$1"
  case "$value" in
    *"'"*|*$'\n'*|*$'\r'*) die "Недопустимый символ (кавычка или перевод строки) в значении для .env" ;;
  esac
  printf "'%s'" "$value"
}

random_hex() { openssl rand -hex "$1" | tr -d '\n'; }
random_fernet() { openssl rand -base64 32 | tr '+/' '-_' | tr -d '\n'; }
valid_domain() {
  [[ "$1" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]]
}
valid_email() {
  [[ "$1" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$ ]]
}

ensure_swap() {
  local mode="${SYNODA_CREATE_SWAP:-auto}"
  case "$mode" in
    false|0|no) return 0 ;;
  esac
  local active_swap
  active_swap="$(swapon --show --noheadings 2>/dev/null || true)"
  if [ -n "$active_swap" ]; then
    say "Swap уже настроен — пропускаем создание"
    return 0
  fi
  local mem_mb
  mem_mb="$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)"
  if [ "$mode" = "auto" ] && [ "$mem_mb" -gt 6144 ]; then
    return 0
  fi
  local size_mb="${SYNODA_SWAP_SIZE_MB:-2048}"
  case "$size_mb" in
    ''|*[!0-9]*) warn "SYNODA_SWAP_SIZE_MB должен быть целым числом — swap не создан"; return 0 ;;
  esac
  if [ "$size_mb" -lt 512 ] || [ "$size_mb" -gt 16384 ]; then
    warn "SYNODA_SWAP_SIZE_MB вне диапазона 512–16384 — swap не создан"
    return 0
  fi
  local avail_mb
  avail_mb="$(df -Pm / | awk 'NR == 2 {print $4}')"
  if [ "${avail_mb:-0}" -lt $((size_mb + 1024)) ]; then
    warn "Недостаточно места на / для swap ${size_mb} МБ (свободно ${avail_mb:-0} МБ) — пропускаем"
    return 0
  fi
  if [ -e /swapfile ]; then
    warn "/swapfile уже существует, но не активен — создание swap пропущено"
    return 0
  fi
  say "Создание swap ${size_mb} МБ для RAM ${mem_mb} МБ (стабильная сборка и пики памяти)"
  if ! fallocate -l "${size_mb}M" /swapfile 2>/dev/null; then
    rm -f -- /swapfile
    dd if=/dev/zero of=/swapfile bs=1M count="$size_mb" status=none
  fi
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  if ! swapon /swapfile; then
    warn "Не удалось включить /swapfile (файловая система не поддерживает swapfile?) — продолжаем без swap"
    rm -f -- /swapfile
    return 0
  fi
  if ! grep -qE '^/swapfile[[:space:]]' /etc/fstab; then
    printf '/swapfile none swap sw 0 0\n' >>/etc/fstab
  fi
  say "Swap ${size_mb} МБ подключён и добавлен в /etc/fstab"
}

[ "$(id -u)" -eq 0 ] || die "Запустите скрипт с правами root: sudo $0"
[ -f "$COMPOSE_FILE" ] || die "Не найден $COMPOSE_FILE. Запускайте скрипт из каталога проекта SYNODA."

if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  if [ "${ID:-}" != "debian" ] || [ "${VERSION_ID:-}" != "13" ]; then
    warn "Скрипт подготовлен для Debian 13; обнаружено: ${PRETTY_NAME:-неизвестно}. Продолжаем, но проверьте совместимость."
  fi
fi

export DEBIAN_FRONTEND=noninteractive

say "Проверка базовых пакетов"
if ! command -v curl >/dev/null 2>&1 || ! command -v openssl >/dev/null 2>&1 || ! command -v apt-get >/dev/null 2>&1; then
  apt-get update
  apt-get install -y --no-install-recommends ca-certificates curl openssl gnupg
fi

install_docker() {
  say "Установка Docker Engine и Compose plugin из официального репозитория Docker для Debian"
  install -m 0755 -d /etc/apt/keyrings
  if [ ! -s /etc/apt/keyrings/docker.asc ]; then
    curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
  fi
  chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  local codename="${VERSION_CODENAME:?VERSION_CODENAME отсутствует в /etc/os-release}"
  local arch
  arch="$(dpkg --print-architecture)"
  if [ "$arch" != "amd64" ] && [ "$arch" != "arm64" ]; then
    die "Архитектура $arch не поддерживается официальным репозиторием Docker в этом скрипте."
  fi
  echo "deb [arch=$arch signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $codename stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
}

if ! command -v docker >/dev/null 2>&1; then
  install_docker
elif ! docker compose version >/dev/null 2>&1; then
  say "Docker найден, но плагин Compose отсутствует — устанавливаем"
  install_docker
fi

systemctl enable --now docker >/dev/null 2>&1 || true
docker info >/dev/null 2>&1 || die "Docker daemon недоступен. Проверьте: systemctl status docker"

FIRST_INSTALL=0
ADMIN_EMAIL=""
ADMIN_PASSWORD=""
GENERATED_PASSWORD=0
SITE_ADDRESS=""
PUBLIC_BASE_URL=""
DOMAIN=""

if [ -f "$ENV_FILE" ]; then
  say "Найден существующий $ENV_FILE — используем сохранённые секреты и настройки"
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
  SITE_ADDRESS="${SYNODA_SITE_ADDRESS:-}"
  PUBLIC_BASE_URL="${SYNODA_PUBLIC_BASE_URL:-}"
  DOMAIN="${SITE_ADDRESS%%:*}"
  ADMIN_EMAIL="${SYNODA_BOOTSTRAP_EMAIL:-}"
  [ -n "$SITE_ADDRESS" ] || die "В $ENV_FILE не задан SYNODA_SITE_ADDRESS"
  [ -n "${POSTGRES_PASSWORD:-}" ] || die "В $ENV_FILE не задан POSTGRES_PASSWORD"
  [ -n "${SYNODA_SECRET_KEY:-}" ] || die "В $ENV_FILE не задан SYNODA_SECRET_KEY"
  chmod 600 "$ENV_FILE" || true
else
  FIRST_INSTALL=1
  say "Первичная настройка SYNODA"
  if [ ! -t 0 ] && [ -z "${SYNODA_DOMAIN:-}${SYNODA_SITE_ADDRESS:-}" ]; then
    die "Неинтерактивный запуск: задайте SYNODA_DOMAIN, SYNODA_ADMIN_EMAIL и SYNODA_ADMIN_PASSWORD (или создайте infra/.env)."
  fi

  DOMAIN="${SYNODA_DOMAIN:-${SYNODA_SITE_ADDRESS:-}}"
  if [ -z "$DOMAIN" ]; then
    while :; do
      read -r -p "Домен SYNODA (A/AAAA-запись должна указывать на этот сервер, например synoda.example.com): " DOMAIN
      if valid_domain "$DOMAIN"; then break; fi
      echo "Некорректный домен. Введите только имя, без https:// и без пути."
    done
  fi
  if ! valid_domain "$DOMAIN"; then
    die "SYNODA_DOMAIN должен быть корректным доменным именем без схемы и пути (например synoda.example.com)."
  fi
  SITE_ADDRESS="$DOMAIN"
  PUBLIC_BASE_URL="https://$DOMAIN"

  ADMIN_EMAIL="${SYNODA_ADMIN_EMAIL:-${SYNODA_BOOTSTRAP_EMAIL:-}}"
  if [ -z "$ADMIN_EMAIL" ]; then
    read -r -p "Email администратора [admin@$DOMAIN]: " ADMIN_EMAIL
    ADMIN_EMAIL="${ADMIN_EMAIL:-admin@$DOMAIN}"
  fi
  valid_email "$ADMIN_EMAIL" || die "Некорректный email администратора: $ADMIN_EMAIL"
  ADMIN_EMAIL="$(printf '%s' "$ADMIN_EMAIL" | tr '[:upper:]' '[:lower:]')"

  ADMIN_PASSWORD="${SYNODA_ADMIN_PASSWORD:-${SYNODA_BOOTSTRAP_PASSWORD:-}}"
  if [ -z "$ADMIN_PASSWORD" ]; then
    if [ -t 0 ]; then
      while :; do
        read -r -s -p "Пароль администратора (минимум 12 символов; Enter — сгенерировать): " ADMIN_PASSWORD
        echo
        if [ -z "$ADMIN_PASSWORD" ]; then
          ADMIN_PASSWORD="$(random_hex 16)"
          GENERATED_PASSWORD=1
          break
        fi
        read -r -s -p "Повторите пароль: " ADMIN_PASSWORD_CONFIRM
        echo
        if [ "$ADMIN_PASSWORD" != "$ADMIN_PASSWORD_CONFIRM" ]; then
          echo "Пароли не совпадают, попробуйте снова."
          continue
        fi
        if [ "${#ADMIN_PASSWORD}" -lt 12 ]; then
          echo "Пароль короче 12 символов."
          continue
        fi
        break
      done
    else
      ADMIN_PASSWORD="$(random_hex 16)"
      GENERATED_PASSWORD=1
    fi
  fi
  [ "${#ADMIN_PASSWORD}" -ge 12 ] || die "Пароль администратора должен быть не короче 12 символов"
  case "$ADMIN_PASSWORD" in
    *"'"*|*$'\n'*|*$'\r'*) die "Пароль администратора не должен содержать одинарную кавычку или перевод строки." ;;
  esac

  ADMIN_NAME="${SYNODA_ADMIN_NAME:-${SYNODA_BOOTSTRAP_NAME:-}}"
  if [ -z "$ADMIN_NAME" ] && [ -t 0 ]; then
    read -r -p "Отображаемое имя владельца [Владелец SYNODA]: " ADMIN_NAME
  fi
  ADMIN_NAME="${ADMIN_NAME:-Владелец SYNODA}"
  ADMIN_NAME="${ADMIN_NAME//\'/’}"

  DB_PASS="$(random_hex 24)"
  SECRET_KEY="$(random_hex 48)"
  ENC_KEY="$(random_fernet)"

  say "Генерация $ENV_FILE (права 600)"
  cat >"$ENV_FILE" <<EOF
# Generated by infra/deploy.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ). Do not commit this file.
COMPOSE_PROJECT_NAME=synoda
SYNODA_API_IMAGE=synoda-api:0.1.0
SYNODA_WEB_IMAGE=synoda-web:0.1.0
SYNODA_SITE_ADDRESS=$(quote_env "$SITE_ADDRESS")
SYNODA_PUBLIC_BASE_URL=$(quote_env "$PUBLIC_BASE_URL")
SYNODA_BIND_ADDRESS=0.0.0.0
SYNODA_HTTP_PORT=80
SYNODA_HTTPS_PORT=443
POSTGRES_DB=synoda
POSTGRES_USER=synoda
POSTGRES_PASSWORD=$(quote_env "$DB_PASS")
SYNODA_SECRET_KEY=$(quote_env "$SECRET_KEY")
SYNODA_ENCRYPTION_KEY=$(quote_env "$ENC_KEY")
SYNODA_ENVIRONMENT=production
SYNODA_COOKIE_SECURE=true
SYNODA_BOOTSTRAP_EMAIL=$(quote_env "$ADMIN_EMAIL")
SYNODA_BOOTSTRAP_PASSWORD=$(quote_env "$ADMIN_PASSWORD")
SYNODA_BOOTSTRAP_NAME=$(quote_env "$ADMIN_NAME")
SYNODA_SYNC_INTERVAL_MINUTES=5
SYNODA_RAW_RETENTION_DAYS=7
SYNODA_AUDIT_RETENTION_DAYS=90
SYNODA_WORKER_MAX_ATTEMPTS=5
SYNODA_AI_ENABLED=false
SYNODA_AI_PROVIDER_LABEL='OpenAI-compatible'
SYNODA_AI_BASE_URL=
SYNODA_AI_API_KEY=
SYNODA_AI_MODEL=
SYNODA_AI_LOCATION=external
SYNODA_AI_FALLBACK_LABEL='Резервный OpenAI-compatible'
SYNODA_AI_FALLBACK_BASE_URL=
SYNODA_AI_FALLBACK_API_KEY=
SYNODA_AI_FALLBACK_MODEL=
SYNODA_AI_FALLBACK_LOCATION=external
SYNODA_AI_TIMEOUT_SECONDS=60
SYNODA_AI_MAX_TOOL_ITERATIONS=4
SYNODA_AI_DAILY_TOKEN_LIMIT=200000
SYNODA_TELEGRAM_BOT_TOKEN=
SYNODA_TELEGRAM_API_BASE=https://api.telegram.org
SYNODA_LOG_LEVEL=INFO
BACKUP_RETENTION_DAYS=14
BACKUP_DIR=$(quote_env "$INFRA_DIR/backups")
EOF
  chmod 600 "$ENV_FILE"
fi

# Load the final environment file (it may have just been generated above) before validation.
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

[ -n "${POSTGRES_PASSWORD:-}" ] || die "POSTGRES_PASSWORD не задан в $ENV_FILE"
[ "${#POSTGRES_PASSWORD}" -ge 16 ] || warn "POSTGRES_PASSWORD короче 16 символов — рекомендуется сменить."
[ -f "$INFRA_DIR/scripts/backup.sh" ] || die "Не найден infra/scripts/backup.sh"
chmod +x "$INFRA_DIR/scripts/"*.sh "$INFRA_DIR/deploy.sh" 2>/dev/null || true
mkdir -p "$INFRA_DIR/backups"
chmod 700 "$INFRA_DIR/backups"

# Optional host firewall: only when UFW is already installed and active.
UFW_STATUS=""
if command -v ufw >/dev/null 2>&1; then
  UFW_STATUS="$(ufw status 2>/dev/null || true)"
fi
if grep -qi '^Status: active' <<<"$UFW_STATUS"; then
  # shellcheck disable=SC1090
  . "$ENV_FILE" >/dev/null 2>&1 || true
  say "UFW активен — открываем HTTP/HTTPS порты SYNODA"
  ufw allow "${SYNODA_HTTP_PORT:-80}/tcp" >/dev/null || true
  ufw allow "${SYNODA_HTTPS_PORT:-443}/tcp" >/dev/null || true
fi

COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE")
# Re-source the final env so variables below reflect either branch.
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
SITE_ADDRESS="${SYNODA_SITE_ADDRESS:-}"
PUBLIC_BASE_URL="${SYNODA_PUBLIC_BASE_URL:-}"
DOMAIN="${SITE_ADDRESS%%:*}"

ensure_swap

say "Проверка конфигурации Docker Compose"
"${COMPOSE[@]}" config -q

say "Сборка и запуск контейнеров SYNODA"
"${COMPOSE[@]}" up -d --build --remove-orphans

say "Ожидание готовности API (миграции, bootstrap, healthcheck)"
API_ID="$("${COMPOSE[@]}" ps -q api)"
[ -n "$API_ID" ] || die "Контейнер api не запущен"
API_HEALTH="starting"
for _ in $(seq 1 90); do
  API_HEALTH="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$API_ID" 2>/dev/null || echo unknown)"
  [ "$API_HEALTH" = "healthy" ] && break
  if [ "$API_HEALTH" = "exited" ] || [ "$API_HEALTH" = "dead" ]; then break; fi
  sleep 2
done
if [ "$API_HEALTH" != "healthy" ]; then
  echo "--- последние логи api ---" >&2
  "${COMPOSE[@]}" logs --tail=80 api >&2 || true
  die "API не стал healthy (статус: $API_HEALTH). Исправьте причину и повторите запуск скрипта."
fi
say "API готов"

# Decide which public URL to probe. Local/custom addresses without a dotted domain are skipped.
PUBLIC_CHECK_URL=""
case "$SITE_ADDRESS" in
  :*|http://*|https://*) PUBLIC_CHECK_URL="" ;;
  *)
    if [ -n "$DOMAIN" ] && valid_domain "$DOMAIN"; then
      PUBLIC_CHECK_URL="https://$DOMAIN/api/v1/health/live"
    fi
    ;;
esac
PUBLIC_CHECK_OK=0
if [ -n "$PUBLIC_CHECK_URL" ]; then
  say "Проверка публичного HTTPS-адреса $PUBLIC_CHECK_URL"
  for _ in $(seq 1 12); do
    if curl -fsS --max-time 10 "$PUBLIC_CHECK_URL" >/dev/null 2>&1; then
      PUBLIC_CHECK_OK=1
      break
    fi
    sleep 3
  done
  if [ "$PUBLIC_CHECK_OK" -ne 1 ]; then
    warn "Публичная проверка HTTPS пока не прошла (DNS, firewall или выпуск сертификата Caddy)."
    warn "Повторите позже: curl -fsS $PUBLIC_CHECK_URL && ${COMPOSE[*]} logs --tail=80 web"
  fi
fi

# Daily backup via systemd timer (Debian has systemd). Minimal containers may lack systemd: skip gracefully.
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  say "Установка systemd-таймера ежедневного бэкапа (03:30, retention из infra/.env)"
  cat >/etc/systemd/system/synoda-backup.service <<EOF
[Unit]
Description=SYNODA daily PostgreSQL backup
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=$ROOT_DIR
Environment=SYNODA_ENV_FILE=$ENV_FILE
ExecStart=$ROOT_DIR/infra/scripts/backup.sh
Nice=10
EOF
  cat >/etc/systemd/system/synoda-backup.timer <<EOF
[Unit]
Description=Daily SYNODA backup timer

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
RandomizedDelaySec=15m

[Install]
WantedBy=timers.target
EOF
  chmod 644 /etc/systemd/system/synoda-backup.service /etc/systemd/system/synoda-backup.timer
  systemctl daemon-reload
  systemctl enable --now synoda-backup.timer >/dev/null 2>&1 || warn "Не удалось включить synoda-backup.timer — проверьте: systemctl status synoda-backup.timer"
else
  warn "systemd недоступен: настройте ежедневный запуск $INFRA_DIR/scripts/backup.sh вручную (cron)."
fi

say "Развёртывание завершено"
if [ "$FIRST_INSTALL" -eq 1 ]; then
  echo "Публичный адрес:  $PUBLIC_BASE_URL"
  echo "Логин владельца:  $ADMIN_EMAIL"
  if [ "$GENERATED_PASSWORD" -eq 1 ]; then
    echo "Сгенерированный пароль (сохранён в $ENV_FILE, права 600): $ADMIN_PASSWORD"
  else
    echo "Пароль владельца сохранён в $ENV_FILE (права 600)."
  fi
else
  echo "Сайт:             ${PUBLIC_BASE_URL:-$SITE_ADDRESS}"
  echo "Владелец:         ${SYNODA_BOOTSTRAP_EMAIL:-см. infra/.env}"
fi
if [ "$FIRST_INSTALL" -eq 1 ] && [ -n "$PUBLIC_CHECK_URL" ] && [ "$PUBLIC_CHECK_OK" -ne 1 ]; then
  echo "HTTPS ещё не подтверждён — проверьте DNS A/AAAA и порты 80/443."
fi
cat <<EOF

Полезные команды (из каталога $ROOT_DIR):
  ${COMPOSE[*]} ps
  ${COMPOSE[*]} logs -f api worker scheduler web
  sudo $INFRA_DIR/scripts/backup.sh
  sudo $INFRA_DIR/scripts/restore.sh /path/to/backup.dump --yes
  systemctl list-timers synoda-backup.timer --no-pager

Обновление: git pull --ff-only && sudo $0
Откат: используйте предыдущий git-коммит/образ и при необходимости restore.sh; см. docs/operations/deploy.md.
Секреты, AI-маршрут и Telegram настраиваются в $ENV_FILE; после правки: ${COMPOSE[*]} up -d --force-recreate api worker scheduler web
EOF
