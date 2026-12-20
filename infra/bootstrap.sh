#!/usr/bin/env bash
# SYNODA one-command bootstrap for an empty Debian 13 server.
#
# Recommended invocation (keeps the terminal attached for domain/password prompts):
#   sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/truecall/synoda/main/infra/bootstrap.sh)"
#
# It installs base prerequisites, clones or updates SYNODA in SYNODA_INSTALL_DIR
# (default /opt/synoda), then hands over to infra/deploy.sh.
set -Eeuo pipefail

say()  { printf '\n\033[1;36m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWARNING:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Запустите с правами root: sudo bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/truecall/synoda/main/infra/bootstrap.sh)\""
command -v apt-get >/dev/null 2>&1 || die "Нужен Debian/apt-get. Для другой ОС клонируйте репозиторий и запустите infra/deploy.sh вручную."

INSTALL_DIR="${SYNODA_INSTALL_DIR:-/opt/synoda}"
REPO_URL="${SYNODA_REPO_URL:-https://github.com/truecall/synoda.git}"
BRANCH="${SYNODA_BRANCH:-main}"
export DEBIAN_FRONTEND=noninteractive

if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  if [ "${ID:-}" != "debian" ] || [ "${VERSION_ID:-}" != "13" ]; then
    warn "Скрипт подготовлен для Debian 13; обнаружено: ${PRETTY_NAME:-неизвестно}. Продолжаем."
  fi
fi

need_packages=()
for pkg in ca-certificates curl git openssl gnupg; do
  pkg_status="$(dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null || true)"
  if ! command -v "$pkg" >/dev/null 2>&1 && [[ "$pkg_status" != *"install ok installed"* ]]; then
    need_packages+=("$pkg")
  fi
done

if [ "${#need_packages[@]}" -gt 0 ]; then
  say "Установка базовых пакетов: ${need_packages[*]}"
  apt-get update
  apt-get install -y --no-install-recommends "${need_packages[@]}"
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  say "Обновление SYNODA в $INSTALL_DIR (ветка $BRANCH)"
  git -C "$INSTALL_DIR" fetch --prune origin "$BRANCH"
  git -C "$INSTALL_DIR" checkout "$BRANCH" >/dev/null
  git -C "$INSTALL_DIR" pull --ff-only origin "$BRANCH"
elif [ -e "$INSTALL_DIR" ]; then
  if [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
    die "Каталог $INSTALL_DIR уже существует и не является git-репозиторием SYNODA. Укажите другой SYNODA_INSTALL_DIR или освободите каталог."
  fi
  rmdir "$INSTALL_DIR"
  say "Клонирование SYNODA в $INSTALL_DIR"
  git clone --branch "$BRANCH" --single-branch --depth 1 "$REPO_URL" "$INSTALL_DIR"
else
  mkdir -p "$(dirname "$INSTALL_DIR")"
  say "Клонирование SYNODA в $INSTALL_DIR"
  git clone --branch "$BRANCH" --single-branch --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

[ -f "$INSTALL_DIR/infra/deploy.sh" ] || die "В $INSTALL_DIR не найден infra/deploy.sh — проверьте SYNODA_REPO_URL и SYNODA_BRANCH."
chmod +x "$INSTALL_DIR/infra/deploy.sh" "$INSTALL_DIR/infra/scripts/"*.sh 2>/dev/null || true

say "Передача управления infra/deploy.sh"
exec "$INSTALL_DIR/infra/deploy.sh"
