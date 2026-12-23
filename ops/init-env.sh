#!/bin/sh
# Generate unique instance keys locally. Never replace keys for an existing DB.
set -eu
umask 077
file=${1:-.env.production}
if [ -e "$file" ] || [ -L "$file" ]; then
  echo "Refusing to overwrite $file" >&2
  exit 1
fi
tmp=$(mktemp "$file.tmp.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" <<'PUBLIC'
# Fill in the public host, allowed HTTPS origins and Kakao app settings.
API_HOST=
CORS_ORIGINS=
KAKAO_APP_ID=
KAKAO_REST_API_KEY=
KAKAO_CLIENT_SECRET=
KAKAO_REDIRECT_URI=

# Optional. Exact domains of verified Kakao account email addresses.
KAKAO_BADGE_DOMAINS=

# Generated once. Back up separately and keep private.
PUBLIC
for key in MYSQL_ROOT_PASSWORD MYSQL_PASSWORD JWT_SECRET ADMIN_TOKEN MQTT_PASSWORD MQTT_ADMIN_PASSWORD; do
  value=$(openssl rand -hex 32)
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
done
ln "$tmp" "$file"
echo "Created $file with private permissions. Fill in the six empty settings."
