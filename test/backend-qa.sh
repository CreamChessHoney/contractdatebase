#!/usr/bin/env bash
# Run every backend suite with throwaway credentials, containers and loopback ports.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
test -x node_modules/.bin/prisma || { echo 'Run npm ci first' >&2; exit 1; }
project=oneul-qa-$(openssl rand -hex 6)
work=$(mktemp -d)
compose() {
  docker compose -p "$project-$1" -f "$work/docker-compose.yml" --env-file /dev/null "${@:2}"
}
cleanup() {
  compose manual down mqtt >/dev/null 2>&1 || true
  compose dynamic down mqtt >/dev/null 2>&1 || true
  docker stop -t 5 "$project-mysql" "$project-redis" >/dev/null 2>&1 || true
  rm -r "$work"
}
trap cleanup EXIT
mkdir "$work/mosquitto"
cp docker-compose.yml "$work/"
cp mosquitto/{acl,start.sh,broker.conf,dynamic.conf,security.json} "$work/mosquitto/"
export NODE_ENV=test JWT_EXPIRES_IN=15m ENABLE_DEV_AUTH=true KAKAO_APP_ID=12345
export LOGIN_RATE_LIMIT=30 CHAT_RATE_LIMIT=60 REFRESH_RATE_LIMIT=60 MQTT_RATE_LIMIT=12
export REDIS_HOST=127.0.0.1 MYSQL_DATABASE=oneul_test_qa MYSQL_USER=oneul
export MQTT_PORT=0 MQTT_WS_PORT=0 MQTT_ADMIN_PASSWORD=''
export MYSQL_PASSWORD MYSQL_ROOT_PASSWORD MQTT_PASSWORD MQTT_TEST_ROOM_PASSWORD MQTT_TEST_ADMIN_PASSWORD JWT_SECRET ADMIN_TOKEN
MYSQL_PASSWORD=$(openssl rand -hex 24)
MYSQL_ROOT_PASSWORD=$(openssl rand -hex 32)
MQTT_PASSWORD=$(openssl rand -hex 32)
MQTT_TEST_ROOM_PASSWORD=$(openssl rand -hex 32)
MQTT_TEST_ADMIN_PASSWORD=$(openssl rand -hex 32)
JWT_SECRET=$(openssl rand -hex 32)
ADMIN_TOKEN=$(openssl rand -hex 32)
docker run -d --rm --name "$project-mysql" -p 127.0.0.1::3306 \
  -e MYSQL_DATABASE -e MYSQL_USER -e MYSQL_PASSWORD -e MYSQL_ROOT_PASSWORD mysql:8.4 >/dev/null
docker run -d --rm --name "$project-redis" -p 127.0.0.1::6379 redis:7 >/dev/null
docker run --rm --entrypoint mosquitto_passwd -v "$work/mosquitto:/cfg" \
  eclipse-mosquitto:2 -b -c /cfg/subscribers 1 "$MQTT_TEST_ROOM_PASSWORD"
compose manual up -d mqtt
MQTT_ADMIN_PASSWORD="$MQTT_TEST_ADMIN_PASSWORD" compose dynamic up -d mqtt
port() { docker port "$project-$1" "$2" | cut -d: -f2; }
export DATABASE_URL="mysql://oneul:$MYSQL_PASSWORD@127.0.0.1:$(port mysql 3306)/oneul_test_qa"
export REDIS_PORT="$(port redis 6379)"
export MQTT_URL="mqtt://127.0.0.1:$(port manual-mqtt-1 1883)"
export MQTT_TEST_READER_URL="ws://127.0.0.1:$(port manual-mqtt-1 9001)/mqtt"
export MQTT_TEST_PUBLISH_PASSWORD="$MQTT_PASSWORD"
export MQTT_TEST_DYNAMIC_URL="mqtt://127.0.0.1:$(port dynamic-mqtt-1 1883)"
export MQTT_TEST_DYNAMIC_READER_URL="ws://127.0.0.1:$(port dynamic-mqtt-1 9001)/mqtt"
./node_modules/.bin/prisma generate
for n in {1..90}; do
  if docker exec "$project-mysql" sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -h127.0.0.1 -uoneul oneul_test_qa -e "SELECT 1"' >/dev/null 2>&1; then break; fi
  if [ "$n" -eq 90 ]; then echo 'MySQL did not start' >&2; exit 1; fi
  sleep 1
done
./node_modules/.bin/prisma migrate deploy
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/eslint 'src/**/*.ts' 'test/**/*.ts'
npm run build
npm test -- --runInBand
npm run test:e2e -- --runInBand
