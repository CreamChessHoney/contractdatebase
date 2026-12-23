#!/usr/bin/env bash
# Logical backup of the standalone deployment. Do not retain chat content.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
config=${ONEUL_ENV_FILE:-.env.production}
dest=${1:-backups}
mkdir -p "$dest"
file="$dest/oneul-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
tmp=$(mktemp "$file.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
docker compose --env-file "$config" -f compose.production.yml exec -T mysql sh -eu -c '
  export MYSQL_PWD="$MYSQL_PASSWORD"
  dump() {
    mysqldump -u"$MYSQL_USER" --no-tablespaces --skip-lock-tables \
      --set-gtid-purged=OFF --default-character-set=utf8mb4 --hex-blob \
      --skip-column-statistics "$@" "$MYSQL_DATABASE"
  }
  dump --no-data
  dump --single-transaction --quick --no-create-info --skip-triggers \
    --ignore-table="$MYSQL_DATABASE.chat_messages"
' | gzip -c > "$tmp"
gzip -t "$tmp"
ln "$tmp" "$file"
printf '%s\n' "$file"
