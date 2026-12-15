#!/usr/bin/env bash
# Zera a base no Redis e reinicia as APIs do PM2.
# Uso: REDIS_HOST=192.168.0.135 REDIS_PASSWORD=... ./scripts/clean-start.sh
set -euo pipefail

HOST="${REDIS_HOST:-127.0.0.1}"
AUTH=()
if [ -n "${REDIS_PASSWORD:-}" ]; then
  AUTH=(--no-auth-warning -a "$REDIS_PASSWORD")
fi

redis-cli -h "$HOST" "${AUTH[@]}" FLUSHALL
redis-cli -h "$HOST" "${AUTH[@]}" BGREWRITEAOF
pm2 restart all
