#!/usr/bin/env bash
# Functional checks of the native core (direct service ports, no edge yet).
. "$(dirname "$0")/env.sh"
A="http://127.0.0.1:$AUTH_PORT" R="http://127.0.0.1:$REST_PORT" S="http://127.0.0.1:$STORAGE_PORT"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
code() { curl -s -o "$T/body" -w '%{http_code}' -m 15 "$@"; }

# 1. GoTrue password sign-in for the seeded admin (password never echoed).
body=$(jq -nc --arg e admin@spike.local --arg p "$ADMIN_PASSWORD" '{email:$e,password:$p}')
check "gotrue: admin password sign-in" "$(code -X POST "$A/token?grant_type=password" -H "apikey: $ANON_KEY" -H 'content-type: application/json' -d "$body")" 200
TOKEN=$(jq -r .access_token "$T/body")
UID_=$(jq -r .user.id "$T/body")
check "gotrue: wrong password rejected" "$(code -X POST "$A/token?grant_type=password" -H "apikey: $ANON_KEY" -H 'content-type: application/json' -d '{"email":"admin@spike.local","password":"wrong-password-123"}')" 400
check "gotrue: MFA TOTP enroll endpoint available" "$(code -X POST "$A/factors" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"factor_type":"totp","friendly_name":"spike-'"$RANDOM"'"}')" 200

# 2. PostgREST + RLS.
check "postgrest: admin sees own company" "$(code "$R/companies?select=name" -H "authorization: Bearer $TOKEN"; jq -r '.[0].name' "$T/body")" "200Spike Co"
check "postgrest: admin role resolved via RLS" "$(code "$R/user_roles?select=role&user_id=eq.$UID_" -H "authorization: Bearer $TOKEN"; jq -r '.[0].role' "$T/body")" "200admin"
check "postgrest: anon sees no companies" "$(code "$R/companies?select=id" -H "apikey: $ANON_KEY"; jq -r 'length' "$T/body")" "2000"
check "postgrest: anon cannot call setup_company (escalation fix)" "$(code -X POST "$R/rpc/setup_company" -H 'content-type: application/json' -d '{"_user_id":"00000000-0000-4000-8000-000000000001","_company_name":"x"}'; jq -r .code "$T/body")" "40142501"

# 3. Storage: service-role upload into the private bucket, signed URL, anon denied.
CID=$(psql_admin -tAc "select id from public.companies where name='Spike Co'")
printf '\xff\xd8\xff\xe0spike-jpeg' > "$T/shot.jpg"
check "storage: upload to private screenshots bucket" "$(code -X POST "$S/object/screenshots/$CID/spike-dev/shot.jpg" -H "authorization: Bearer $SERVICE_ROLE_KEY" -H 'content-type: image/jpeg' -H 'x-upsert: true' --data-binary @"$T/shot.jpg")" 200
check "storage: anon read denied" "$(code "$S/object/screenshots/$CID/spike-dev/shot.jpg" -H "authorization: Bearer $ANON_KEY")" 400
# Since migration 20261130100300 browsers cannot read/sign the evidence bucket directly;
# only the service role (evidence-url) can. A signed-in admin must be refused here.
check "storage: admin cannot sign evidence URLs directly (evidence-url only)" "$(code -X POST "$S/object/sign/screenshots/$CID/spike-dev/shot.jpg" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"expiresIn":60}')" 400
check "storage: service role signs, URL returns the bytes" "$(code -X POST "$S/object/sign/screenshots/$CID/spike-dev/shot.jpg" -H "authorization: Bearer $SERVICE_ROLE_KEY" -H 'content-type: application/json' -d '{"expiresIn":60}' >/dev/null; curl -s -m 10 "$S$(jq -r '.signedURL // empty' "$T/body")" | cmp -s - "$T/shot.jpg" && echo same)" same

# 4. Extensions the DLP plan relies on.
# No Monisys migration creates pgmq yet (task T13 will); create it here, then remove it again.
check "pgmq: create extension + send/read round trip" "$(psql_admin -tA <<'SQL' | sed -n 3p
create extension if not exists pgmq;
select pgmq.create('spike_q');
select pgmq.send('spike_q', '{"k":1}');
select message->>'k' from pgmq.read('spike_q', 30, 1);
select pgmq.drop_queue('spike_q');
drop extension pgmq;
SQL
)" 1
check "pg_cron: Monisys job scheduled" "$(psql_admin -tAc "select count(*) from cron.job where jobname='cleanup-stale-sessions'")" 1
check "migrations: every repo migration applied" "$(psql_admin -tAc "select count(*) from supabase_migrations.schema_migrations")" "$(ls "$REPO_ROOT"/supabase/migrations/*.sql | wc -l)"

echo "core smoke: $pass passed, $fail failed"; [[ $fail -eq 0 ]]
