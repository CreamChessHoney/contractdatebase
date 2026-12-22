#!/bin/sh
set -eu
umask 077
config=/mosquitto/config
mosquitto_passwd -b -c /tmp/passwd backend "${MQTT_PASSWORD:?Set MQTT_PASSWORD for the backend}"
unset MQTT_PASSWORD
# Only allow numeric room names in the optional mosquitto_passwd file.
if [ -f "$config/subscribers" ]; then
  awk -F: 'NF != 2 || $1 !~ /^[1-9][0-9]*$/ || !$2 || seen[$1]++ {exit 1}' "$config/subscribers"
  cat "$config/subscribers" >> /tmp/passwd
fi
cp "$config/acl" /tmp/acl
chmod 600 /tmp/passwd /tmp/acl
chown mosquitto:mosquitto /tmp/passwd /tmp/acl
exec mosquitto -c "$config/broker.conf"
