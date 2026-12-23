#!/usr/bin/env bash
# Restore strictly into a new, network-isolated, disposable container.
set -euo pipefail
umask 077
archive=${1:?provide a local .sql.gz backup}
gzip -t "$archive"
suffix=$(openssl rand -hex 8)
export MYSQL_ROOT_PASSWORD
MYSQL_ROOT_PASSWORD=$(openssl rand -hex 32)
db=$(docker run --detach --rm --network none --name "oneul-restore-$suffix" \
  --env MYSQL_ROOT_PASSWORD --env MYSQL_DATABASE=oneul mysql:8.4 --skip-log-bin)
trap 'docker stop -t 8 "$db" >/dev/null' EXIT
query() {
  docker exec -i "$db" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot --protocol=tcp -h127.0.0.1 -N -B oneul'
}
for n in {1..90}; do
  if echo 'SELECT 1' | query >/dev/null 2>&1; then break; fi
  if [ "$n" -eq 90 ]; then echo "MySQL did not start" >&2; exit 1; fi
  sleep 1
done
gzip -dc "$archive" | query >/dev/null
test "$(echo "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='oneul' AND table_name IN ('users','tickets','applications','chat_rooms','chat_messages','reports','ledger','_prisma_migrations')" | query)" = 8
test "$(echo 'SELECT COUNT(*) FROM chat_messages' | query)" = 0
migrations=$(echo 'SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL' | query)
test "$migrations" -ge 1
echo 'CHECK TABLE users, tickets, applications, chat_rooms, chat_messages, reports, ledger, _prisma_migrations' \
  | query | awk -F '\t' '$3=="status" && $4=="OK" { ok++ } END { exit (ok!=8) }'
echo "Restore OK · 7 application tables · $migrations applied migrations · 0 chat messages"
