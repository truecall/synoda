#!/bin/sh
set -eu

cd /app

# Migrations are safe to re-run and run before accepting traffic.
alembic upgrade head

# Idempotent first-owner bootstrap; it skips when any user already exists.
python -m synoda.bootstrap

exec uvicorn synoda.main:app \
    --host 0.0.0.0 \
    --port 8000 \
    --workers 1 \
    --no-access-log
