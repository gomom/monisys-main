#!/usr/bin/env bash
# A short gap does not split a session, a long one does. Check-ins go through agent-ingest over HTTP;
# gaps are made by moving last_activity back. Uses its own company, removed at the end. Test stack only.
#   FUNCTIONS_URL=http://127.0.0.1:PORT tests another functions container against the same database.
. "$(dirname "$0")/env.sh"
F="${FUNCTIONS_URL:-http://127.0.0.1:$EDGE_PORT/functions/v1}"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
cleanup() { q "delete from public.events where company_id in (select id from public.companies where name = 'Gap Co'); delete from public.devices where company_id in (select id from public.companies where name = 'Gap Co'); delete from public.companies where name = 'Gap Co'" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
CO=$(q "insert into public.companies (name) values ('Gap Co') returning id" | head -1)
q "update public.licenses set plan = 'pro', status = 'active', expires_at = now() + interval '1 day', max_devices = 20 where company_id = '$CO'" >/dev/null
K="msk_$(head -c 24 /dev/urandom | base64 -w0 | tr -dc 'A-Za-z0-9')"
q "insert into public.agent_keys (company_id, name, key_prefix, key_hash) values ('$CO', 'gap', '${K:0:8}', '$(printf '%s' "$K" | sha256sum | cut -d' ' -f1)')" >/dev/null
# in_ <device> [user] [event type]: one check-in; prints the HTTP status.
in_() { curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST "$F/agent-ingest" -H "x-api-key: $K" -H 'content-type: application/json' \
  --data "{\"device_id\":\"$1\",\"username\":\"${2:-ann}\",\"events\":[{\"type\":\"${3:-app}\",\"ts\":$(date +%s),\"data\":{\"app\":\"T\",\"duration\":5}}]}"; }
# away <device> <gap>: the session began an hour before and was last seen <gap> ago; the cleanup job has run.
away() { q "update public.sessions set login_time = now() - interval '1 hour', last_activity = now() - interval '$2', status = 'idle' where device_id = '$1' and company_id = '$CO' and status in ('active', 'idle')" >/dev/null; }
# state <device>: sessions / open sessions
state() { q "select count(*) || '/' || count(*) filter (where logout_time is null) from public.sessions where device_id = '$1' and company_id = '$CO'"; }

check "first check-in starts a session" "$(in_ g1)$(state g1)" 2001/1
away g1 '2 minutes';  check "2 minutes away: same session" "$(in_ g1)$(state g1)" 2001/1
check "and it is active again" "$(q "select status from public.sessions where device_id = 'g1' and company_id = '$CO'")" active
away g1 '4 minutes 50 seconds'; check "just under 5 minutes: same session" "$(in_ g1)$(state g1)" 2001/1
away g1 '6 minutes';  check "6 minutes away: a new session, the old one closed" "$(in_ g1)$(state g1)" 2002/1
check "the old one ends at its last activity" "$(q "select round(extract(epoch from logout_time - login_time) / 60) from public.sessions where device_id = 'g1' and company_id = '$CO' and logout_time is not null")" 54
in_ g2 >/dev/null; away g2 '2 minutes'; check "another person after a gap: a new session" "$(in_ g2 bob)$(state g2)" 2002/1
in_ g5 >/dev/null; away g5 '2 minutes'; q "update public.sessions set status = 'active' where device_id = 'g5' and company_id = '$CO'" >/dev/null
check "the same before the cleanup job has run" "$(in_ g5 bob)$(state g5)" 2002/1
in_ g3 >/dev/null; away g3 '1 minute'; q "update public.sessions set status = 'logged_out', logout_time = now() where device_id = 'g3' and company_id = '$CO'" >/dev/null
check "ended by hand stays ended" "$(in_ g3)$(state g3)" 2002/1
in_ g4 >/dev/null; q "update public.sessions set login_time = now() - interval '1 hour' where device_id = 'g4' and company_id = '$CO'" >/dev/null; in_ g4 ann idle >/dev/null
check "a check-in with only idle time does not split the session" "$(in_ g4)$(state g4)" 2001/1
echo "$pass passed, $fail failed"; [[ "$fail" == 0 ]]
