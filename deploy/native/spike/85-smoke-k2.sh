#!/usr/bin/env bash
# K2 checks (tasks/k2-dashboard.md): dashboard_summary values against the K1 fixtures, filters,
# department scope, validation, "pay attention", and live_status. Runs 80-smoke-k1.sh first to
# (re)build the fixtures. Spike database only.
. "$(dirname "$0")/env.sh"
E="http://127.0.0.1:$EDGE_PORT"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
as_user() {
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" -c "$2" -c "commit" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^COMMIT$\|^ROLLBACK$' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /'
}

bash "$(dirname "$0")/80-smoke-k1.sh" > "$T/k1.log" 2>&1 || { echo "K1 fixtures failed:"; tail -5 "$T/k1.log"; exit 1; }
CID=$(q "select id from public.companies where name='Spike Co'")
uid() { q "select id from auth.users where email='$1'"; }
ADMIN_A=$(uid k1-admin-a@spike.local); MGR_ENG=$(uid k1-mgr-eng@spike.local); AUDITOR=$(uid k1-auditor@spike.local); ADMIN_B=$(uid k1-admin-b@spike.local)
ENG=$(q "select id from public.departments where company_id='$CID' and name='K1 Eng'")
BACK=$(q "select id from public.departments where company_id='$CID' and name='K1 Backend'")
SALES=$(q "select id from public.departments where company_id='$CID' and name='K1 Sales'")
BOB=$(q "select id from public.employees where company_id='$CID' and full_name='K1 Bob'")
H=$(( $(date +%s) / 3600 * 3600 - 3 * 86400 ))
DS() { as_user "$1" "select public.dashboard_summary(to_timestamp($2), to_timestamp($3)${4:+, $4})"; }

echo "== dashboard values (two hours of K1 fixtures)"
J=$(DS "$ADMIN_A" $H $((H + 7200)))
check "kpis: active/idle/productive/neutral/unproductive/undefined/people" \
  "$(echo "$J" | jq -c '.kpis.current | [.active,.idle,.productive,.neutral,.unproductive,.undefined,.people]')" "[8880,900,6240,600,0,2040,5]"
check "kpis: no previous-period data -> null, not zeros" "$(echo "$J" | jq -c '.kpis.previous')" "null"
check "range: hourly buckets in the company time zone" "$(echo "$J" | jq -r '"\(.range.bucket)|\(.range.timezone)|\(.timeline|length)"')" "hour|$(q "select timezone from public.companies where id='$CID'")|2"
check "timeline: per-hour rating split" "$(echo "$J" | jq -c '[.timeline[] | [.productive,.neutral,.undefined,.idle]]')" "[[6000,600,300,900],[240,0,1740,0]]"
check "timeline: buckets add up to the KPIs" "$(echo "$J" | jq '[.timeline[] | .productive+.neutral+.unproductive+.undefined] | add')" 8880
check "employees: ranked by active time (ties by name), with productive time" "$(echo "$J" | jq -c '[.employees[] | select(.name|test("^(K1|k1)")) | [.name,.active,.productive]][:3]')" '[["K1 Alice",3840,1200],["K1 Bob",3840,3840],["K1 Carol",480,480]]'
check "departments: direct members" "$(echo "$J" | jq -c '[.departments[] | select(.name|test("K1")) | [.name,.active]] | sort')" '[["K1 Backend",3840],["K1 Eng",3840],["K1 Sales",840]]'
check "categories: development first" "$(echo "$J" | jq -c '.categories[0] | [.key,.active,.rating]')" '["development",4440,"productive"]'
check "apps: top app and time" "$(echo "$J" | jq -c '.apps[0] | [.name,.active]')" '["visual studio code",3840]'
check "websites: both sites, nothing else" "$(echo "$J" | jq -c '[.websites[] | [.name,.active]] | sort')" '[["github.com",600],["youtube.com",600]]'

echo "== filters, scope, validation"
check "filter: department includes sub-departments" "$(DS "$ADMIN_A" $H $((H + 7200)) "'$ENG'" | jq '.kpis.current.active')" 7680
check "filter: leaf department" "$(DS "$ADMIN_A" $H $((H + 7200)) "'$BACK'" | jq '.kpis.current.active')" 3840
check "filter: employee ids" "$(DS "$ADMIN_A" $H $((H + 7200)) "null, array['$BOB']::uuid[]" | jq '.kpis.current.active')" 3840
check "scope: department manager sees only own subtree" "$(DS "$MGR_ENG" $H $((H + 7200)) | jq -c '[.kpis.current.active, (.employees|length)]')" "[7680,2]"
check "scope: manager cannot filter outside scope" "$(DS "$MGR_ENG" $H $((H + 7200)) "'$SALES'" | grep -o 'outside your scope')" "outside your scope"
check "scope: auditor denied" "$(DS "$AUDITOR" $H $((H + 7200)) | grep -o 'does not include activity analytics')" "does not include activity analytics"
check "tenant: other company sees nothing of ours" "$(DS "$ADMIN_B" $H $((H + 7200)) | jq -c '[.kpis.current, (.employees|length)]')" "[null,0]"
check "tenant: other company's department rejected" "$(DS "$ADMIN_B" $H $((H + 7200)) "'$ENG'" | grep -o 'Unknown department')" "Unknown department"
check "validation: range over 366 days" "$(DS "$ADMIN_A" $((H - 400 * 86400)) $H | grep -o 'must not exceed 366 days')" "must not exceed 366 days"
check "validation: reversed range" "$(DS "$ADMIN_A" $H $((H - 3600)) | grep -o 'valid time range')" "valid time range"
check "validation: more than 200 employee ids" "$(DS "$ADMIN_A" $H $((H + 3600)) "null, array_fill(gen_random_uuid(), array[201])" | grep -o 'At most 200')" "At most 200"
check "daily buckets for ranges over 2 days" "$(DS "$ADMIN_A" $((H - 3 * 86400)) $((H + 7200)) | jq -r '.range.bucket')" "day"

echo "== pay attention (previous vs current period)"
P0=$((H - 2 * 86400))
psql_admin >/dev/null <<SQL
delete from public.employees where company_id = '$CID' and full_name = 'K2 Eve';
delete from public.activity_hourly where device_id = 'k2-dev-att';
with e as (insert into public.employees (company_id, full_name) values ('$CID', 'K2 Eve') returning id)
insert into public.employee_identities (company_id, employee_id, kind, value) select '$CID', id, 'username', 'k2-eve' from e;
insert into public.activity_hourly (company_id, hour, device_id, username, item_id, active_seconds)
select '$CID', to_timestamp(v.h), 'k2-dev-att', 'k2-eve', i.id, v.s
from (values ($P0, 'microsoft excel', '', 3000), ($P0 + 3600, 'microsoft excel', '', 600), ($P0 + 3600, 'google chrome', 'youtube.com', 2400)) v(h, app, dom, s)
join public.activity_items i on i.company_id = '$CID' and i.app = v.app and i.domain = v.dom;
SQL
q "select public.rebuild_activity_daily('$CID')" >/dev/null   # rows above were written directly, not by the job
A=$(DS "$ADMIN_A" $((P0 + 3600)) $((P0 + 7200)))
check "attention: productive share fell 100 -> 20" "$(echo "$A" | jq -c '[.attention[] | select(.name=="K2 Eve" and .metric=="productive_share") | [.previous,.current]]')" "[[100.0,20.0]]"
check "attention: unproductive time increase" "$(echo "$A" | jq -c '[.attention[] | select(.name=="K2 Eve" and .metric=="unproductive_increase") | [.previous,.current]]')" "[[0,2400]]"
check "kpis: previous period present for change" "$(echo "$A" | jq -c '[.kpis.previous.productive, .kpis.current.unproductive]')" "[3000,2400]"

echo "== daily model"
check "daily = hourly totals for every K1 device" "$(q "select count(*) from (select device_id, sum(active_seconds) a, sum(idle_seconds) i from public.activity_hourly where device_id like 'k1-dev-%' group by 1) h full join (select s.device_id, sum(d.active_seconds) a, sum(d.idle_seconds) i from public.activity_daily d join public.activity_subjects s on s.id = d.subject_id where s.device_id like 'k1-dev-%' group by 1) d using (device_id) where h.a is distinct from d.a or h.i is distinct from d.i")" 0
TZ0=$(q "select timezone from public.companies where id='$CID'")
DAYS="(date_trunc('day', to_timestamp($H) at time zone '$TZ0') at time zone '$TZ0')"
check "daily path: whole local days > 48 h use the daily model" "$(as_user "$ADMIN_A" "select public.dashboard_summary($DAYS - interval '1 day', $DAYS + interval '2 days') -> 'range' ->> 'source'")" "daily"
check "daily path: same totals as the hourly rollups for those days" \
  "$(as_user "$ADMIN_A" "select (public.dashboard_summary($DAYS - interval '1 day', $DAYS + interval '2 days') -> 'kpis' -> 'current' ->> 'active')::bigint = (select sum(active_seconds) from public.employee_activity_totals($DAYS - interval '1 day', $DAYS + interval '2 days'))")" "t"
q "update public.companies set timezone = 'Asia/Tokyo' where id = '$CID'" >/dev/null
check "time zone change rebuilds days (totals unchanged)" "$(q "select (select sum(active_seconds) from public.activity_daily where company_id='$CID') = (select sum(active_seconds) from public.activity_hourly where company_id='$CID')")" "t"
check "time zone change moves hours to the new local day" "$(q "select count(*) > 0 from public.activity_daily d join public.activity_subjects s on s.id=d.subject_id where s.device_id='k1-dev-1' and d.day = (to_timestamp($H) at time zone 'Asia/Tokyo')::date")" "t"
q "update public.companies set timezone = '$TZ0' where id = '$CID'" >/dev/null
check "rollup job keeps the daily model in step" "$(q "select (select sum(active_seconds) from public.activity_daily where company_id='$CID') = (select sum(active_seconds) from public.activity_hourly where company_id='$CID')")" "t"

echo "== live status"
NOW=$(date +%s)
psql_admin >/dev/null <<SQL
delete from public.devices where device_id in ('k2-dev-live', 'k2-dev-off');
delete from public.events where device_id in ('k2-dev-live', 'k2-dev-off');
insert into public.devices (device_id, username, company_id, status, last_seen) values
  ('k2-dev-live', 'K2-Eve', '$CID', 'online', now() - interval '20 seconds'),
  ('k2-dev-off', 'k1-alice', '$CID', 'offline', now() - interval '1 hour');
insert into public.events (device_id, username, company_id, type, ts, data) values
  ('k2-dev-live', 'k2-eve', '$CID', 'heartbeat', $((NOW - 30)), '{"session_start": $((NOW - 3600))}'),
  ('k2-dev-live', 'k2-eve', '$CID', 'app_usage', $((NOW - 120)), '{"app_name": "Google Chrome"}'),
  ('k2-dev-live', 'k2-eve', '$CID', 'web_activity', $((NOW - 60)), '{"domain": "github.com", "url": "https://github.com/", "browser": "chrome", "action": "page_visit"}'),
  ('k2-dev-off', 'k1-alice', '$CID', 'lock', $((NOW - 3700)), '{}');
SQL
LS="select device_id||'|'||coalesce(employee_name,'-')||'|'||status||'|'||coalesce(state,'-')||'|'||coalesce(current_app,'-')||'|'||coalesce(current_domain,'-')||'|'||coalesce(extract(epoch from since)::bigint::text,'-') from public.live_status()"
check "live: online device with app, site, state, session start" "$(as_user "$ADMIN_A" "$LS where device_id='k2-dev-live'")" "k2-dev-live|K2 Eve|online|active|google chrome|github.com|$((NOW - 3600))"
check "live: offline device shows last check-in, no state" "$(as_user "$ADMIN_A" "select status||'|'||coalesce(state,'-')||'|'||(abs(extract(epoch from since - (now() - interval '1 hour'))) < 5) from public.live_status() where device_id='k2-dev-off'")" "offline|-|true"
check "live: department manager sees own subtree only" "$(as_user "$MGR_ENG" "select string_agg(device_id, ',' order by device_id) from public.live_status() where device_id like 'k2-dev-%'")" "k2-dev-off"
check "live: department filter" "$(as_user "$ADMIN_A" "select count(*) from public.live_status('$SALES') where device_id like 'k2-%'")" 0
check "live: auditor denied" "$(as_user "$AUDITOR" "select count(*) from public.live_status()" | grep -o 'does not include activity analytics')" "does not include activity analytics"
check "live: other company sees none of ours" "$(as_user "$ADMIN_B" "select count(*) from public.live_status() where device_id like 'k%'")" 0
q "update public.activity_rollup_state set watermark = now() - interval '10 minutes'" >/dev/null
psql_admin -c "update public.events set created_at = now() - interval '5 minutes' where device_id = 'k2-dev-live'" >/dev/null
q "select public.run_activity_rollups()" >/dev/null
check "live: today's time from rollups (GitHub productive, plain Chrome not)" "$(as_user "$ADMIN_A" "select work_related_today > 0 and active_today >= work_related_today + 30 from public.live_status() where device_id='k2-dev-live'")" t

echo "== REST"
body=$(jq -nc --arg e admin@spike.local --arg p "$ADMIN_PASSWORD" '{email:$e,password:$p}')
curl -s -o "$T/body" -X POST "$E/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H 'content-type: application/json' -d "$body"
TOKEN=$(jq -r .access_token "$T/body")
code() { curl -s -o "$T/body" -w '%{http_code}' -m 30 "$@"; }
check "rest: dashboard RPC" "$(code -X POST "$E/rest/v1/rpc/dashboard_summary" -H "apikey: $ANON_KEY" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "{\"_from\":\"$(date -u -d "@$H" +%FT%TZ)\",\"_to\":\"$(date -u -d "@$((H + 7200))" +%FT%TZ)\"}")|$(jq '.kpis.current.active' "$T/body")" "200|8880"
check "rest: anon denied dashboard" "$(code -X POST "$E/rest/v1/rpc/dashboard_summary" -H "apikey: $ANON_KEY" -H 'content-type: application/json' -d '{"_from":"2026-01-01T00:00:00Z","_to":"2026-01-02T00:00:00Z"}')" 401
check "rest: live status RPC" "$(code -X POST "$E/rest/v1/rpc/live_status" -H "apikey: $ANON_KEY" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}')" 200
check "rest: anon denied live status" "$(code -X POST "$E/rest/v1/rpc/live_status" -H "apikey: $ANON_KEY" -H 'content-type: application/json' -d '{}')" 401

echo "K2 smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
