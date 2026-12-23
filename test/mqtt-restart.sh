#!/bin/sh
# Exercise the documented room provisioning flow without using developer credentials.
set -eu
unset MQTT_ADMIN_PASSWORD
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
mkdir "$tmp/mosquitto"
cp docker-compose.yml "$tmp"
cp mosquitto/acl mosquitto/start.sh mosquitto/broker.conf "$tmp/mosquitto"
cd "$tmp"
export MQTT_PORT=0 MQTT_WS_PORT=0 MQTT_PASSWORD="$(openssl rand -hex 24)"
project="oneul-mqtt-test-$(openssl rand -hex 6)"
compose() { docker compose -p "$project" -f docker-compose.yml "$@"; }
cleanup() {
  compose down mqtt
  cd /
  rm -r "$tmp"
}
trap cleanup EXIT
password=$(openssl rand -hex 24)
provision() {
  docker run --rm --entrypoint mosquitto_passwd -v "$PWD/mosquitto:/cfg" eclipse-mosquitto:2 -b "$@"
}
subscribe() {
  for retry in 1 2 3 4 5; do
    if compose exec -T mqtt mosquitto_sub -h 127.0.0.1 -u "$1" -P "$password" -t "couple/$1/chat" -E -W 2; then
      return 0
    fi
    sleep 1
  done
  compose logs mqtt
  return 1
}
provision -c /cfg/subscribers 1 "$password"
compose up -d mqtt
subscribe 1
provision /cfg/subscribers 2 "$password"
compose restart mqtt
subscribe 2
subscribe 1
echo 'MQTT restart checks passed'
