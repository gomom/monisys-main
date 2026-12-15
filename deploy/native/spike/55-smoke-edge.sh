#!/usr/bin/env bash
# End-to-end through the native nginx edge, the way the console and agents call it.
. "$(dirname "$0")/env.sh"
E="http://127.0.0.1:$EDGE_PORT"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
code() { curl -s -o "$T/body" -w '%{http_code}' -m 20 "$@"; }

check "edge: /auth/v1/health" "$(code "$E/auth/v1/health")" 200
body=$(jq -nc --arg e admin@spike.local --arg p "$ADMIN_PASSWORD" '{email:$e,password:$p}')
code -X POST "$E/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H 'content-type: application/json' -d "$body" >/dev/null
TOKEN=$(jq -r .access_token "$T/body")
check "edge: /rest/v1 with admin JWT" "$(code "$E/rest/v1/companies?select=name" -H "apikey: $ANON_KEY" -H "authorization: Bearer $TOKEN"; jq -r '.[0].name' "$T/body")" "200Spike Co"
check "edge: browser CORS preflight from console origin" "$(curl -s -o /dev/null -w '%{http_code}' -X OPTIONS "$E/rest/v1/companies" -H "Origin: $E" -H 'Access-Control-Request-Method: GET')" 204

# Agent key exactly as the console creates it: msk_ + 32 random bytes, only the SHA-256 stored.
CID=$(psql_admin -tAc "select id from public.companies where name='Spike Co'")
KEY="msk_$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')"
HASH=$(printf '%s' "$KEY" | sha256sum | cut -d' ' -f1)
psql_admin -c "insert into public.agent_keys (company_id, name, key_prefix, key_hash) values ('$CID', 'spike-$RANDOM', '${KEY:0:8}', '$HASH')" >/dev/null

NOW=$(date +%s)
JPEG_B64=$(printf '\xff\xd8\xff\xe0\x00\x10JFIF\x00spike' | base64 -w0)
cat > "$T/batch.json" <<EOF
{"device_id":"spike-dev-01","username":"spike-user","events":[
 {"type":"heartbeat","ts":$NOW,"data":{"hostname":"SPIKE-PC","os":"Ubuntu 24.04"}},
 {"type":"app","ts":$NOW,"data":{"app":"Terminal"}},
 {"type":"screenshot","ts":$NOW,"data":{"image_base64":"$JPEG_B64"}}]}
EOF
check "functions: agent-ingest accepts a batch (native Deno)" "$(code -X POST "$E/functions/v1/agent-ingest" -H "x-api-key: $KEY" -H 'content-type: application/json' --data-binary @"$T/batch.json")" 200
echo "      response: $(jq -c . "$T/body" | cut -c1-160)"
check "functions: wrong agent key rejected" "$(code -X POST "$E/functions/v1/agent-ingest" -H 'x-api-key: msk_wrong' -H 'content-type: application/json' --data-binary @"$T/batch.json")" 401
check "db: device registered by ingest" "$(psql_admin -tAc "select count(*) from public.devices where device_id='spike-dev-01' and company_id='$CID'")" 1
check "db: events stored" "$(psql_admin -tAc "select count(*) >= 2 from public.events where device_id='spike-dev-01'")" t
check "storage: screenshot object written by the function" "$(psql_admin -tAc "select count(*) >= 1 from storage.objects where bucket_id='screenshots' and name like '$CID/%spike-dev-01%'")" t
check "functions: unknown function is 404" "$(code "$E/functions/v1/nope")" 404

echo "edge smoke: $pass passed, $fail failed"; [[ $fail -eq 0 ]]
