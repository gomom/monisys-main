#!/usr/bin/env bash
# Fills empty secret values in deploy/.env (creates it from .env.example if missing).
# Existing values are kept, so it is safe to re-run. Requires: bash, openssl.
set -euo pipefail

cd "$(dirname "$0")/.."
ENV_FILE="${ENV_FILE:-.env}"   # override for a separate test stack
[ -f "$ENV_FILE" ] || cp .env.example "$ENV_FILE"
chmod 600 "$ENV_FILE"

command -v openssl >/dev/null || { echo "openssl is required" >&2; exit 1; }

get() { grep -E "^$1=" "$ENV_FILE" | head -n1 | cut -d= -f2-; }
set_if_empty() {
  local key=$1 value=$2
  if ! grep -qE "^$key=" "$ENV_FILE"; then
    printf '%s=%s\n' "$key" "$value" >>"$ENV_FILE"
  elif [ -z "$(get "$key")" ]; then
    # value is [A-Za-z0-9._-] only, safe for sed with '|' delimiter
    sed -i.bak "s|^$key=.*|$key=$value|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  else
    return 0
  fi
  echo "  set $key"
}

rand_hex() { openssl rand -hex "$1"; }
rand_pw() { openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c "$1"; }
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }

sign_jwt() { # role secret
  local header payload sig iat exp
  iat=$(date +%s)
  exp=$((iat + 10 * 365 * 24 * 3600)) # 10 years; rotate by regenerating JWT_SECRET + keys
  header=$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)
  payload=$(printf '{"role":"%s","iss":"supabase","iat":%d,"exp":%d}' "$1" "$iat" "$exp" | b64url)
  sig=$(printf '%s.%s' "$header" "$payload" | openssl dgst -sha256 -hmac "$2" -binary | b64url)
  printf '%s.%s.%s' "$header" "$payload" "$sig"
}

echo "Writing secrets to deploy/$ENV_FILE"
set_if_empty POSTGRES_PASSWORD "$(rand_hex 24)"
set_if_empty JWT_SECRET "$(rand_hex 32)"
JWT_SECRET=$(get JWT_SECRET)
if [ ${#JWT_SECRET} -lt 32 ]; then echo "JWT_SECRET must be at least 32 characters" >&2; exit 1; fi
set_if_empty ANON_KEY "$(sign_jwt anon "$JWT_SECRET")"
set_if_empty SERVICE_ROLE_KEY "$(sign_jwt service_role "$JWT_SECRET")"
set_if_empty SECRET_KEY_BASE "$(rand_hex 32)"
set_if_empty CRON_SECRET "$(rand_hex 24)"
set_if_empty INFRA_LOG_SECRET "$(rand_hex 24)"
set_if_empty ADMIN_PASSWORD "$(rand_pw 20)"

# Ed25519 key pair for signed policy bundles (roadmap Phase 3). Private key: base64 PKCS#8 DER,
# used only by the functions service. Public key: base64 raw 32 bytes, pinned in agent builds.
if [ -z "$(get POLICY_SIGNING_KEY)" ] || [ -z "$(get POLICY_SIGNING_PUBLIC_KEY)" ]; then
  keydir=$(mktemp -d)
  trap 'rm -rf "$keydir"' EXIT
  ( umask 077
    openssl genpkey -algorithm ed25519 -outform DER -out "$keydir/policy.der" 2>/dev/null ) \
    || { echo "openssl cannot generate Ed25519 keys (needs OpenSSL >= 1.1.1)" >&2; exit 1; }
  priv=$(openssl base64 -A -in "$keydir/policy.der")
  pub=$(openssl pkey -inform DER -in "$keydir/policy.der" -pubout -outform DER | tail -c 32 | openssl base64 -A)
  set_if_empty POLICY_SIGNING_KEY "$priv"
  set_if_empty POLICY_SIGNING_PUBLIC_KEY "$pub"
  rm -rf "$keydir"
fi

echo "Done. Admin sign-in: $(get ADMIN_EMAIL) / password in deploy/$ENV_FILE (ADMIN_PASSWORD)."
echo "If you changed JWT_SECRET by hand, clear ANON_KEY and SERVICE_ROLE_KEY and re-run."
