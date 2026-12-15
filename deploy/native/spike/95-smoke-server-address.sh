#!/usr/bin/env bash
# Settings Phase 3 (tasks/settings-phase3.md): agent-ingest records the address each upload was sent
# to, settings_overview groups agents by it, server-info shows the configured addresses to admins
# only, and the database rejects malformed values. Uses the K1 fixtures. Spike / test stack only.
. "$(dirname "$0")/env.sh"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
E="http://127.0.0.1:$EDGE_PORT"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
as_user() {
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" -c "$2" -c "commit" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^COMMIT$\|^ROLLBACK$' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /' || true
}
b64url() { base64 -w0 | tr '+/' '-_' | tr -d '='; }
jwt_for() { # user id -> short-lived access token signed with this stack's JWT secret
  local h p s
  h=$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)
  p=$(printf '{"sub":"%s","role":"authenticated","aud":"authenticated","exp":%s}' "$1" "$(( $(date +%s) + 600 ))" | b64url)
  s=$(printf '%s.%s' "$h" "$p" | openssl dgst -sha256 -hmac "$JWT_SECRET" -binary | b64url)
  printf '%s.%s.%s' "$h" "$p" "$s"
}

bash "$(dirname "$0")/80-smoke-k1.sh" > "$T/k1.log" 2>&1 || { echo "K1 fixtures failed:"; tail -5 "$T/k1.log"; exit 1; }
CID=$(q "select id from public.companies where name='Spike Co'")
ADMIN=$(q "select id from auth.users where email='k1-admin-a@spike.local'"); MGR=$(q "select id from auth.users where email='k1-mgr-all@spike.local'")
KEY="msk_$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')"
HASH=$(printf '%s' "$KEY" | sha256sum | cut -d' ' -f1)
q "insert into public.agent_keys (company_id, name, key_prefix, key_hash) values ('$CID', 'addr-$RANDOM', '${KEY:0:8}', '$HASH')" >/dev/null
q "delete from public.devices where device_id like 'addr-dev-%'" >/dev/null
upload() { # device, Host header the agent used, base URL
  local now; now=$(date +%s)
  printf '{"device_id":"%s","username":"addr-user","events":[{"type":"heartbeat","ts":%s,"data":{"hostname":"ADDR-PC"}}]}' "$1" "$now" > "$T/addr.json"
  curl -s -o /dev/null -w '%{http_code}' -m 15 -X POST "${3:-$E}/functions/v1/agent-ingest" -H "Host: $2" -H "x-api-key: $KEY" -H 'content-type: application/json' --data-binary @"$T/addr.json"
}

echo "== agents' address"
check "upload to gomgom.local:8000 accepted" "$(upload addr-dev-1 GomGom.local:8000)" 200
check "the address is recorded (host name, lower-case)" "$(q "select server_host from public.devices where device_id = 'addr-dev-1'")" "gomgom.local"
check "upload to an old IP accepted" "$(upload addr-dev-2 192.168.100.7:8000)" 200
check "its address is recorded too" "$(q "select server_host from public.devices where device_id = 'addr-dev-2'")" "192.168.100.7"
check "an upload through the web container (same-origin proxy) keeps the agent's address" "$(upload addr-dev-3 gomgom.local:3080 "http://127.0.0.1:28081")|$(q "select server_host from public.devices where device_id = 'addr-dev-3'")" "200|gomgom.local"
check "a later upload updates it" "$(upload addr-dev-2 gomgom.local:8000)|$(q "select server_host from public.devices where device_id = 'addr-dev-2'")" "200|gomgom.local"
check "the database rejects a malformed address" "$(q "update public.devices set server_host = 'evil.com/x' where device_id = 'addr-dev-1'" 2>&1 | grep -o 'devices_server_host_check')" "devices_server_host_check"

echo "== settings overview"
O=$(as_user "$ADMIN" "select public.settings_overview()")
check "agents grouped by address for the admin's company" "$(echo "$O" | jq -c '[.address.agents_by_host[] | select(.host == "gomgom.local") | .agents][0]')" 3
check "each address appears once" "$(echo "$O" | jq '[.address.agents_by_host[].host] | length == (unique | length)')" true

echo "== server-info"
check "no token: 401" "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$E/functions/v1/server-info")" 401
check "manager: 403" "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$E/functions/v1/server-info" -H "authorization: Bearer $(jwt_for "$MGR")" -H "apikey: $ANON_KEY")" 403
INFO=$(curl -s -m 10 "$E/functions/v1/server-info" -H "authorization: Bearer $(jwt_for "$ADMIN")" -H "apikey: $ANON_KEY")
check "admin: the configured addresses" "$(echo "$INFO" | jq -r '.api_external_url')" "$(grep '^API_EXTERNAL_URL=' "$TEST_STACK_DIR/.env" | cut -d= -f2- | sed 's#/*$##')"
check "admin: only the two public addresses, nothing else" "$(echo "$INFO" | jq -c 'keys')" '["api_external_url","site_url"]'

q "delete from public.devices where device_id like 'addr-dev-%'; delete from public.agent_keys where key_hash = '$HASH'" >/dev/null
echo "Server address smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
