#!/bin/sh
# Always provision a fresh MySQL with no network or mounted data volumes.
set -eu
cd "$(dirname "$0")/.."
db=$(docker run --rm -d --network none -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=oneul_test_seed mysql:8.4)
trap 'docker stop "$db" >/dev/null' EXIT
sql() { docker exec -i "$db" mysql -uroot -N -B oneul_test_seed "$@"; }
attempts=0
until sql -e 'SELECT 1' >/dev/null 2>&1 && docker exec "$db" sh -c 'test "$(cat /proc/1/comm)" = mysqld'; do
  attempts=$((attempts + 1))
  if [ "$attempts" -ge 90 ]; then docker logs "$db"; exit 1; fi
  sleep 1
done
for migration in prisma/migrations/*/migration.sql; do sql < "$migration"; done
seed() { sql < prisma/seed.sql; }
check() {
  actual=$(sql -e "$1")
  if [ "$actual" != "$2" ]; then
    echo "Expected $2, got $actual for $1" >&2
    exit 1
  fi
}
seed
seed
check 'SELECT CONCAT_WS(",",(SELECT COUNT(*) FROM users),(SELECT COUNT(*) FROM tickets),(SELECT COUNT(*) FROM applications),(SELECT COUNT(*) FROM chat_rooms),(SELECT COUNT(*) FROM chat_messages),(SELECT COUNT(*) FROM reports))' '6,3,3,1,4,1'
sql -e "UPDATE chat_rooms SET session_state='CLOSED',expires_at=UTC_TIMESTAMP() - INTERVAL 8 DAY; DELETE FROM chat_messages;"
seed
check 'SELECT COUNT(*) FROM chat_messages' 0
sql -e "DELETE FROM reports; DELETE FROM chat_rooms; UPDATE applications SET status='PENDING';"
seed
check 'SELECT COUNT(*) FROM chat_rooms' 0
sql <<'SQL'
INSERT INTO tickets (host_id,track,region,place_name,event_date,time_range,story,cost_label,skinship_rule,calling_rule,pre_questions)
  SELECT host_id,track,region,place_name,event_date,'10:00~11:00',story,cost_label,skinship_rule,calling_rule,pre_questions FROM tickets WHERE place_name='롯데월드';
INSERT INTO applications (ticket_id,guest_id,answers,message,status)
  SELECT ticket_id,guest_id,answers,message,'CHATTING' FROM applications;
SQL
seed
check 'SELECT COUNT(*) FROM chat_rooms' 0
check 'SELECT COUNT(*) FROM tickets' 4
check 'SELECT COUNT(*) FROM applications' 6
sql < prisma/reset.sql
sql -e "INSERT INTO users (kakao_id,nickname,gender,track) VALUES ('seed-adult-f','existing','F','HIGH_SCHOOL');"
seed
check "SELECT track FROM users WHERE kakao_id='seed-adult-f'" HIGH_SCHOOL
check 'SELECT COUNT(*) FROM tickets t JOIN users u ON t.host_id=u.id WHERE t.track<>u.track' 0
check 'SELECT COUNT(*) FROM applications a JOIN users u ON a.guest_id=u.id JOIN tickets t ON t.id=a.ticket_id WHERE t.track<>u.track' 0
check 'SELECT COUNT(*) FROM chat_rooms' 0
echo 'Seed checks passed'
