#!/usr/bin/env bash
# Subscriptions by number of devices (tasks/device-subscriptions.md): under the limit, the exact
# boundary, over the limit, a freed slot, expiry, downgrade, concurrency, and who may change limits.
# Devices register the real way, through agent-ingest over HTTP. Uses its own companies ("Sub Co",
# "Sub Co 2"), removed at the end. Spike / test stack only.
. "$(dirname "$0")/env.sh"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
E="http://127.0.0.1:$EDGE_PORT"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
b64url() { base64 -w0 | tr '+/' '-_' | tr -d '='; }
jwt_for() {
  local h p s
  h=$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)
  p=$(printf '{"sub":"%s","role":"authenticated","aud":"authenticated","exp":%s}' "$1" "$(( $(date +%s) + 600 ))" | b64url)
  s=$(printf '%s.%s' "$h" "$p" | openssl dgst -sha256 -hmac "$JWT_SECRET" -binary | b64url)
  printf '%s.%s.%s' "$h" "$p" "$s"
}
# rest <user> <method> <path> [json]: PostgREST as a console user; prints the HTTP status, body in $T/rest.
rest() {
  curl -s -m 15 -o "$T/rest" -w '%{http_code}' -X "$2" "$E/rest/v1/$3" -H "apikey: $ANON_KEY" \
    -H "authorization: Bearer $(jwt_for "$1")" -H 'content-type: application/json' -H 'prefer: return=representation' ${4:+--data "$4"}
}
# reg <agent key> <device id> [outfile]: one agent check-in with an event; prints the HTTP status.
reg() {
  curl -s -m 30 -o "${3:-$T/reg}" -w '%{http_code}' -X POST "$E/functions/v1/agent-ingest" -H "x-api-key: $1" -H 'content-type: application/json' \
    --data "{\"device_id\":\"$2\",\"username\":\"sub-user\",\"events\":[{\"type\":\"app\",\"ts\":$(date +%s),\"data\":{\"app\":\"Terminal\"}}]}"
}
mkkey() { # company -> agent key
  local k; k="msk_$(head -c 32 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')"
  q "insert into public.agent_keys (company_id, name, key_prefix, key_hash) values ('$1', 'sub', '${k:0:8}', '$(printf '%s' "$k" | sha256sum | cut -d' ' -f1)')" >/dev/null
  echo "$k"
}
mkuser() { # email, company, role -> id
  local id; id=$(q "insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', '$1', now(), now()) returning id")
  psql_admin >/dev/null <<SQL
insert into public.profiles (user_id, email, company_id, status) values ('$id', '$1', '$2', 'approved') on conflict (user_id) do update set company_id = excluded.company_id, status = 'approved';
delete from public.user_roles where user_id = '$id';
insert into public.user_roles (user_id, role, company_id) values ('$id', '$3', '$2');
SQL
  echo "$id"
}
cleanup() {
  psql_admin >/dev/null 2>&1 <<'SQL' || true
delete from public.license_keys where notes = 'sub-smoke';
create temp table sc as select id from public.companies where name in ('Sub Co', 'Sub Co 2');
delete from public.events where company_id in (select id from sc); delete from public.alerts where company_id in (select id from sc);
delete from public.devices where company_id in (select id from sc);
delete from public.profiles where email like 'sub-%@spike.local'; delete from auth.users where email like 'sub-%@spike.local';
delete from public.companies where id in (select id from sc);
SQL
}
plans_orig=$(q "select string_agg(format('(%L,%s)', plan, max_devices), ',') from public.subscription_plans" 2>/dev/null || true)
finish() { cleanup; [[ -n "$plans_orig" ]] && q "update public.subscription_plans p set max_devices = v.n from (values $plans_orig) v(plan, n) where v.plan = p.plan" >/dev/null 2>&1 || true; }
trap finish EXIT
cleanup
[[ -n "$plans_orig" ]] || { echo "FAIL  subscription_plans does not exist"; exit 1; }

CO=$(q "insert into public.companies (name) values ('Sub Co') returning id")
CO2=$(q "insert into public.companies (name) values ('Sub Co 2') returning id")
KEY=$(mkkey "$CO"); KEY2=$(mkkey "$CO2")
ADM=$(mkuser sub-admin@spike.local "$CO" admin)
VIEW=$(mkuser sub-viewer@spike.local "$CO" viewer)
PLAT=$(q "select user_id from public.platform_admins limit 1")
lic() { q "update public.licenses set $1 where company_id = '$CO'" >/dev/null; }
n() { q "select count(*) from public.devices where company_id = '$CO'"; }
field() { jq -r "$1" "${2:-$T/reg}"; }
mine() { rest "$ADM" POST rpc/get_my_license '{}' >/dev/null; jq -r "$1" "$T/rest"; }

echo "== plans"
check "every plan has a device limit" "$(q "select count(*) from public.subscription_plans where plan in ('starter','pro','enterprise') and max_devices >= 1")" 3
check "a new company gets its plan's limit (trial starter)" "$(mine '.[0].max_devices')" "$(q "select max_devices from public.subscription_plans where plan='starter'")"
check "no devices counted yet" "$(mine '.[0].used_devices')" 0

echo "== under the limit, boundary, over the limit (limit 3)"
lic "max_devices = 3"
check "device 1 of 3 accepted" "$(reg "$KEY" sub-d1)" 200
check "device 2 of 3 accepted" "$(reg "$KEY" sub-d2)" 200
check "device 3 of 3 accepted (exactly at the limit)" "$(reg "$KEY" sub-d3)" 200
check "device 4 rejected" "$(reg "$KEY" sub-d4)" 402
check "rejection has a machine-readable code" "$(field .code)" device_limit
check "rejection explains the limit and what to do" "$(field .error)" "Device limit reached: this subscription allows 3 devices and 3 are registered. Remove a device or upgrade the plan."
check "nothing stored for the rejected device" "$(q "select (select count(*) from public.devices where device_id='sub-d4') + (select count(*) from public.events where device_id='sub-d4') + (select count(*) from public.sessions where device_id='sub-d4')")" 0
check "exactly 3 registered" "$(n)" 3
check "a registered device still reports at the limit" "$(reg "$KEY" sub-d2)" 200
check "agent self-check (no events) is refused too" "$(curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST "$E/functions/v1/agent-ingest" -H "x-api-key: $KEY" -H 'content-type: application/json' --data '{"device_id":"sub-d4","username":"u","events":[]}')" 402
check "console sees the usage" "$(mine '.[0] | "\(.used_devices)/\(.max_devices)"')" 3/3
check "the database itself refuses (no client can bypass it)" "$(q "insert into public.devices (device_id, company_id) values ('sub-d4', '$CO')" 2>&1 | grep -oE 'Device limit reached|HINT:  device_limit' | paste -sd, )" "Device limit reached,HINT:  device_limit"
check "another company is not affected" "$(reg "$KEY2" sub-x1)" 200
check "moving a device into a full company is refused" "$(q "update public.devices set company_id = '$CO' where device_id = 'sub-x1'" 2>&1 | grep -oE 'Device limit reached')" "Device limit reached"

echo "== removing a device frees a slot"
check "company admin removes a device" "$(rest "$ADM" DELETE "devices?device_id=eq.sub-d1")" 200
check "a viewer cannot remove devices" "$(rest "$VIEW" DELETE "devices?device_id=eq.sub-d2" >/dev/null; jq length "$T/rest")" 0
check "the freed slot is usable" "$(reg "$KEY" sub-d4)" 200
check "only one slot was freed" "$(reg "$KEY" sub-d5)" 402
check "still exactly 3" "$(n)" 3

echo "== raising the limit"
lic "max_devices = 4"
check "upgrade takes effect at once" "$(reg "$KEY" sub-d5)" 200
check "and is bounded again" "$(reg "$KEY" sub-d6)" 402

echo "== downgrade"
lic "plan = 'pro', status = 'active', max_devices = null, expires_at = now() + interval '30 days'"
q "update public.subscription_plans set max_devices = 2 where plan = 'starter'; update public.subscription_plans set max_devices = 6 where plan = 'pro'" >/dev/null
check "pro: limit comes from the plan" "$(mine '.[0] | "\(.used_devices)/\(.max_devices)"')" 4/6
lic "plan = 'starter'"
check "downgraded: over the limit, shown as 4/2" "$(mine '.[0] | "\(.used_devices)/\(.max_devices)"')" 4/2
check "downgraded: registered devices keep working" "$(reg "$KEY" sub-d2)$(reg "$KEY" sub-d5)" 200200
check "downgraded: no device was dropped" "$(n)" 4
check "downgraded: new devices refused" "$(reg "$KEY" sub-d7)" 402
q "delete from public.devices where company_id='$CO' and device_id in ('sub-d2','sub-d3')" >/dev/null
check "at the new limit: still refused" "$(reg "$KEY" sub-d7)" 402
q "delete from public.devices where company_id='$CO' and device_id = 'sub-d4'" >/dev/null
check "below the new limit: accepted" "$(reg "$KEY" sub-d7)" 200

echo "== expired and suspended"
lic "expires_at = now() - interval '1 minute'"
check "expired: new device refused" "$(reg "$KEY" sub-d8)" 402
check "expired: says the license, not the limit" "$(field .code)" license_inactive
check "expired: registered device refused too" "$(reg "$KEY" sub-d5)" 402
check "expired: the database refuses new devices" "$(lic "max_devices = 50"; q "insert into public.devices (device_id, company_id) values ('sub-d8', '$CO')" 2>&1 | grep -oE 'HINT:  license_inactive')" "HINT:  license_inactive"
check "expired: registrations are kept" "$(n)" 2
check "expired: console hides devices" "$(rest "$ADM" GET "devices?select=id" >/dev/null; jq length "$T/rest")" 0
lic "status = 'suspended', expires_at = null"
check "suspended: refused" "$(reg "$KEY" sub-d5)$(field .code)" 402license_inactive
lic "status = 'trial', trial_ends_at = now() - interval '1 minute'"
check "trial over: refused" "$(reg "$KEY" sub-d5)" 402
lic "status = 'active', expires_at = now() + interval '30 days', trial_ends_at = null, max_devices = 2"
check "renewed: registered device works again" "$(reg "$KEY" sub-d5)" 200
check "renewed: the limit still applies" "$(reg "$KEY" sub-d8)" 402

echo "== simultaneous registrations (limit 3, 12 new devices at once)"
q "delete from public.devices where company_id='$CO'" >/dev/null; lic "max_devices = 3"
for i in $(seq 1 12); do ( reg "$KEY" "sub-p$i" "$T/par.$i.body" > "$T/par.$i" ) & done; wait
check "exactly 3 accepted, 9 refused" "$(for i in $(seq 1 12); do cat "$T/par.$i"; echo; done | sort | uniq -c | awk '{printf "%s:%s ", $2, $1}')" "200:3 402:9 "
check "exactly 3 stored" "$(n)" 3
q "delete from public.devices where company_id='$CO'" >/dev/null; lic "max_devices = 1"
for i in 1 2 3 4 5 6; do ( reg "$KEY" sub-same "$T/par.$i.body" > "$T/par.$i" ) & done; wait
check "one device checking in 6 times at once uses one slot" "$(for i in 1 2 3 4 5 6; do cat "$T/par.$i"; echo; done | sort -u | paste -sd,)|$(n)" "200|1"

# Deterministic race for the last slot: A inserts and stays uncommitted while B inserts.
q "delete from public.devices where company_id='$CO'" >/dev/null; lic "max_devices = 1"
( psql_admin -tA -c "begin" -c "insert into public.devices (device_id, company_id) values ('sub-race-a', '$CO')" -c "select pg_sleep(3)" -c "commit" >/dev/null 2>&1 ) &
sleep 1
B_OUT=$(q "insert into public.devices (device_id, company_id) values ('sub-race-b', '$CO')" 2>&1 | grep -oE 'Device limit reached' || true)
wait
check "two devices racing for the last slot: the second waits, then is refused" "$B_OUT|$(n)" "Device limit reached|1"
q "delete from public.devices where company_id='$CO'" >/dev/null; reg "$KEY" sub-same >/dev/null

echo "== who may change limits"
check "company admin cannot raise their own limit" "$(rest "$ADM" PATCH "licenses?company_id=eq.$CO" '{"max_devices":999}' >/dev/null; q "select max_devices from public.licenses where company_id='$CO'")" 1
check "company admin cannot change a plan" "$(rest "$ADM" PATCH "subscription_plans?plan=eq.starter" '{"max_devices":999}' >/dev/null; q "select max_devices from public.subscription_plans where plan='starter'")" 2
check "company admin cannot add a plan" "$(rest "$ADM" POST subscription_plans '{"plan":"pro2","max_devices":5}')" 403
check "platform operator can change a plan" "$(rest "$PLAT" PATCH "subscription_plans?plan=eq.starter" '{"max_devices":8}')|$(q "select max_devices from public.subscription_plans where plan='starter'")" "200|8"
check "platform operator can set a company's own limit" "$(rest "$PLAT" PATCH "licenses?company_id=eq.$CO" '{"max_devices":7}')|$(mine '.[0].max_devices')" "200|7"
check "zero, negative and huge limits are refused" "$(rest "$PLAT" PATCH "licenses?company_id=eq.$CO" '{"max_devices":0}')$(rest "$PLAT" PATCH "subscription_plans?plan=eq.starter" '{"max_devices":-1}')$(rest "$PLAT" PATCH "licenses?company_id=eq.$CO" '{"max_devices":100001}')" 400400400
check "operator overview shows devices" "$(rest "$PLAT" POST rpc/platform_license_overview '{}' >/dev/null; jq -r '.[] | select(.company_name=="Sub Co") | "\(.used_devices)/\(.max_devices)/\(.device_limit_override)"' "$T/rest")" 1/7/7
check "anonymous cannot read plans" "$(curl -s -m 15 -o /dev/null -w '%{http_code}' "$E/rest/v1/subscription_plans" -H "apikey: $ANON_KEY")" 401

echo "== license keys"
issue() { q "insert into public.license_keys (key_hash, key_prefix, plan, max_seats, duration_days, notes, max_devices) values ('$(printf '%s' "$1" | sha256sum | cut -d' ' -f1)', '${1:0:5}', '$2', 5, 30, 'sub-smoke', $3)" >/dev/null; }
K1=SUB11-AAAAA-BBBBB-CCC01; K2=SUB22-AAAAA-BBBBB-CCC02
issue $K1 pro 12; issue $K2 pro null
check "a key with a device count sets it" "$(rest "$ADM" POST rpc/activate_license "{\"_key\":\"$K1\"}")|$(mine '.[0].max_devices')" "200|12"
check "a key without one uses the plan's" "$(rest "$ADM" POST rpc/activate_license "{\"_key\":\"$K2\"}")|$(mine '.[0].max_devices')" "200|6"

echo "device subscription smoke: $pass passed, $fail failed"; [[ $fail -eq 0 ]]
