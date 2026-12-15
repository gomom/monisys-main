#!/usr/bin/env bash
# K1 foundation checks (tasks/k1-foundation.md): department tree, employees and identities,
# read scope per role, rating model, hourly rollups (attribution, caps, hour split, late
# arrival, idempotency, backfill), reclassification, retention, REST/RLS and audit.
# Creates and replaces its own fixtures (names starting with K1 / k1-) in the spike database only.
. "$(dirname "$0")/env.sh"
E="http://127.0.0.1:$EDGE_PORT"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
code() { curl -s -o "$T/body" -w '%{http_code}' -m 30 "$@"; }
J='content-type: application/json'
q() { psql_admin -tA -c "$1"; }
# Run one statement as an authenticated user (RLS and auth.uid() apply). Prints rows or the error.
as_user() {
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" -c "$2" -c "commit" 2>&1 \
    | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /'
}

CID=$(q "select id from public.companies where name='Spike Co'")
H=$(( $(date +%s) / 3600 * 3600 - 3 * 86400 ))   # an hour three days ago (inside the 31-day window)
HTS=$(date -u -d "@$H" +%FT%TZ); H2TS=$(date -u -d "@$((H + 7200))" +%FT%TZ)

echo "== fixtures"
psql_admin <<SQL >/dev/null
delete from public.profiles where email like 'k1-%@spike.local';
delete from auth.users where email like 'k1-%@spike.local';
delete from public.companies where name = 'K1 Other Co';
delete from public.employees where company_id = '$CID' and full_name like 'K1 %';
delete from public.employees where company_id = '$CID' and full_name in ('k1-dave', 'k1-erin');
delete from public.departments where company_id = '$CID' and name like 'K1 %';
delete from public.events where device_id like 'k1-dev-%';
delete from public.activity_hourly where device_id like 'k1-dev-%';
update public.classification_rules set category = 'entertainment' where company_id = '$CID' and kind = 'domain' and lower(pattern) = 'youtube.com';
SQL

USERS=$(psql_admin -tA <<SQL
with b as (insert into public.companies (name) values ('K1 Other Co') returning id)
select id from b;
SQL
)
BID=$USERS
q "insert into public.licenses (company_id, status, trial_ends_at) values ('$BID', 'trial', now() + interval '30 days') on conflict (company_id) do update set status = 'trial', trial_ends_at = excluded.trial_ends_at" >/dev/null
check "new company: default categories seeded" "$(q "select count(*) >= 20 from public.activity_categories where company_id='$BID'")" t
check "new company: starter rules seeded (priority 1000)" "$(q "select count(*) > 50 from public.classification_rules where company_id='$BID' and priority=1000")" t

ENG=$(q "insert into public.departments (company_id, name) values ('$CID', 'K1 Eng') returning id")
BACK=$(q "insert into public.departments (company_id, name, parent_id) values ('$CID', 'K1 Backend', '$ENG') returning id")
SALES=$(q "insert into public.departments (company_id, name) values ('$CID', 'K1 Sales') returning id")
BDEPT=$(q "insert into public.departments (company_id, name) values ('$BID', 'K1 B Dept') returning id")

mkuser() { # email, company, role, department-or-empty -> user id
  local id; id=$(q "insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
                    values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', '$1', now(), now()) returning id")
  psql_admin >/dev/null <<SQL
insert into public.profiles (user_id, email, company_id, status) values ('$id', '$1', '$2', 'approved')
  on conflict (user_id) do update set company_id = excluded.company_id, status = 'approved';
delete from public.user_roles where user_id = '$id';
insert into public.user_roles (user_id, role, company_id, department_id) values ('$id', '$3', '$2', ${4:-null});
SQL
  echo "$id"
}
MGR_ENG=$(mkuser k1-mgr-eng@spike.local "$CID" manager "'$ENG'")
MGR_ALL=$(mkuser k1-mgr-all@spike.local "$CID" manager)
AUDITOR=$(mkuser k1-auditor@spike.local "$CID" auditor)
ADMIN_A=$(mkuser k1-admin-a@spike.local "$CID" admin)
ADMIN_B=$(mkuser k1-admin-b@spike.local "$BID" admin)

ALICE=$(q "insert into public.employees (company_id, full_name, department_id) values ('$CID', 'K1 Alice', '$ENG') returning id")
BOB=$(q "insert into public.employees (company_id, full_name, department_id) values ('$CID', 'K1 Bob', '$BACK') returning id")
CAROL=$(q "insert into public.employees (company_id, full_name, department_id, email) values ('$CID', 'K1 Carol', '$SALES', ' Carol@Example.COM ') returning id")
DANA=$(q "insert into public.employees (company_id, full_name) values ('$CID', 'K1 Dana') returning id")
psql_admin >/dev/null <<SQL
insert into public.employee_identities (company_id, employee_id, kind, value) values
  ('$CID', '$ALICE', 'username', 'k1-alice'), ('$CID', '$BOB', 'username', 'k1-bob'),
  ('$CID', '$CAROL', 'username', 'k1-carol'), ('$CID', '$DANA', 'device', 'k1-dev-4');
SQL

# Agent event stream (offsets in seconds from H); created 5 minutes ago so the incremental job sees it.
psql_admin >/dev/null <<SQL
create temporary table k1_ev (dev text, usr text, off int, type text, data jsonb);
insert into k1_ev values
 ('k1-dev-1','K1-Alice',    0,'app_usage','{"app_name":"Microsoft Excel"}'),
 ('k1-dev-1','K1-Alice',  600,'app_usage','{"app_name":"Google Chrome"}'),
 ('k1-dev-1','K1-Alice',  600,'web_activity','{"url":"https://www.youtube.com/watch","domain":"youtube.com","browser":"chrome","action":"page_visit"}'),
 ('k1-dev-1','K1-Alice', 1200,'web_activity','{"url":"https://github.com/x","domain":"github.com","browser":"chrome","action":"page_visit"}'),
 ('k1-dev-1','K1-Alice', 1500,'web_activity','{"url":"https://github.com/x","domain":"youtube.com","browser":"chrome","action":"active_time","duration_seconds":300}'),
 ('k1-dev-1','K1-Alice', 1800,'idle','{"state":"idle","idle_seconds":300}'),
 ('k1-dev-1','K1-Alice', 2400,'idle','{"state":"active","idle_duration":900}'),
 ('k1-dev-1','K1-Alice', 2700,'app_usage','{"app_name":"Notepad"}'),
 ('k1-dev-1','K1-Alice', 2820,'web_activity','{"url":"https://reddit.com/r","domain":"reddit.com","browser":"firefox","action":"page_visit"}'),
 ('k1-dev-1','K1-Alice', 3000,'lock','{"action":"locked"}'),
 ('k1-dev-1','K1-Alice', 3900,'unlock','{"action":"unlocked","lock_duration":900}'),
 ('k1-dev-2','k1-bob',      0,'app_usage','{"app_name":"Visual Studio Code"}'),
 ('k1-dev-3','k1-carol',    0,'app_usage','{"app_name":"Microsoft Outlook"}'),
 ('k1-dev-3','k1-carol',   60,'heartbeat','{}'), ('k1-dev-3','k1-carol', 120,'heartbeat','{}'),
 ('k1-dev-4', null,         0,'app_usage','{"app_name":"Microsoft Excel"}'), ('k1-dev-4', null, 60,'heartbeat','{}'),
 ('k1-dev-5','k1-dave',     0,'app_usage','{"app_name":"Microsoft Excel"}'), ('k1-dev-5','k1-dave', 60,'heartbeat','{}');
insert into k1_ev select 'k1-dev-1','K1-Alice', g,'heartbeat','{}' from generate_series(0, 5340, 60) g;
insert into k1_ev select 'k1-dev-2','k1-bob', g,'heartbeat','{}' from generate_series(0, 3540, 60) g;
insert into public.events (device_id, username, company_id, type, ts, data, created_at)
select dev, usr, '$CID', type, $H + off, data, now() - interval '5 minutes' from k1_ev;
SQL

echo "== department tree and employee guards"
check "tree: cycle rejected" "$(q "update public.departments set parent_id='$BACK' where id='$ENG'" 2>&1 | grep -o 'would create a cycle')" "would create a cycle"
check "tree: parent from another company rejected" "$(q "update public.departments set parent_id='$BDEPT' where id='$SALES'" 2>&1 | grep -o 'same company')" "same company"
check "tree: self parent rejected" "$(q "update public.departments set parent_id='$SALES' where id='$SALES'" 2>&1 | grep -o 'own parent')" "own parent"
depth=$(psql_admin -tA 2>&1 <<SQL
do \$\$ declare p uuid := null; i int; begin
  for i in 1..9 loop
    insert into public.departments (company_id, name, parent_id) values ('$CID', 'K1 deep ' || i, p) returning id into p;
  end loop; end \$\$;
SQL
) || true
check "tree: ninth level rejected" "$(echo "$depth" | grep -o 'at most 8 levels')" "at most 8 levels"
check "tree: eight levels allowed (nothing left behind by the failed batch)" "$(q "select count(*) from public.departments where name like 'K1 deep %'")" 0
check "employee: department of another company rejected" "$(q "insert into public.employees (company_id, full_name, department_id) values ('$CID', 'K1 X', '$BDEPT')" 2>&1 | grep -o 'same company')" "same company"
check "employee: unknown time zone rejected" "$(q "update public.employees set timezone='Mars/Base' where id='$ALICE'" 2>&1 | grep -o 'Unknown time zone')" "Unknown time zone"
check "employee: valid time zone accepted" "$(q "update public.employees set timezone='Africa/Cairo' where id='$ALICE' returning timezone")" "Africa/Cairo"
check "employee: email normalised" "$(q "select email from public.employees where id='$CAROL'")" "carol@example.com"
check "identity: other company's employee rejected" "$(q "insert into public.employee_identities (company_id, employee_id, kind, value) values ('$BID', '$ALICE', 'username', 'x')" 2>&1 | grep -o 'same company')" "same company"
check "identity: duplicate username rejected" "$(q "insert into public.employee_identities (company_id, employee_id, kind, value) values ('$CID', '$BOB', 'username', 'K1-ALICE ')" 2>&1 | grep -o 'duplicate key')" "duplicate key"
check "company: unknown time zone rejected" "$(q "update public.companies set timezone='Nowhere' where id='$BID'" 2>&1 | grep -o 'Unknown time zone')" "Unknown time zone"

echo "== rollups"
q "update public.activity_rollup_state set watermark = now() - interval '10 minutes' where id = 1" >/dev/null
R=$(q "select public.run_activity_rollups()")
check "job: processed our 5 devices without errors" "$(echo "$R" | jq -r '"\(.devices >= 5)|\(.errors | length)"')" "true|0"
# Hold the job's lock in another session, then run the job: it must skip, not wait.
( psql_admin -c "begin" -c "select pg_advisory_xact_lock(hashtextextended('activity_rollup', 0))" -c "select pg_sleep(4)" -c "rollback" >/dev/null 2>&1 & )
sleep 1
check "job: second concurrent run is skipped, not blocked" "$(q "select public.run_activity_rollups()" | grep -o 'another rollup is running')" "another rollup is running"
sleep 3

tot() { # device -> "active|idle" over both hours
  q "select coalesce(sum(active_seconds),0)||'|'||coalesce(sum(idle_seconds),0) from public.activity_hourly where device_id='$1'"
}
item() { # device, app, domain -> active|idle
  q "select coalesce(sum(h.active_seconds),0)||'|'||coalesce(sum(h.idle_seconds),0) from public.activity_hourly h join public.activity_items i on i.id=h.item_id where h.device_id='$1' and i.app='$2' and i.domain='$3'"
}
check "attribution: Excel 10 min" "$(item k1-dev-1 'microsoft excel' '')" "600|0"
check "attribution: same-second app switch + page visit -> youtube in Chrome" "$(item k1-dev-1 'google chrome' 'youtube.com')" "600|0"
check "attribution: github active 10 min, idle 15 min (retroactive idle start)" "$(item k1-dev-1 'google chrome' 'github.com')" "600|900"
check "attribution: active_time record does not switch domain" "$(q "select count(*) from public.activity_hourly h join public.activity_items i on i.id=h.item_id where h.device_id='k1-dev-1' and i.domain='youtube.com' and h.hour=to_timestamp($H)")" 1
check "attribution: other browser's history visit ignored in Notepad" "$(item k1-dev-1 'notepad' 'reddit.com')" "0|0"
check "attribution: lock is away; Notepad 5 + 29 min (offline cap 5 min)" "$(item k1-dev-1 'notepad' '')" "2040|0"
check "attribution: username stored lower-case" "$(q "select distinct username from public.activity_hourly where device_id='k1-dev-1'")" "k1-alice"
check "hour split: a full hour is exactly 3600 s" "$(q "select sum(active_seconds) from public.activity_hourly where device_id='k1-dev-2' and hour=to_timestamp($H)")" 3600
check "hour split: 240 s carried into the next hour" "$(q "select sum(active_seconds) from public.activity_hourly where device_id='k1-dev-2' and hour=to_timestamp($H + 3600)")" 240
check "cap: agent stops -> 2 min + 5 min cap" "$(tot k1-dev-3)" "420|0"
check "no hour exceeds 3600 s per device" "$(q "select count(*) from (select hour, device_id from public.activity_hourly where device_id like 'k1-dev-%' group by 1,2 having sum(active_seconds+idle_seconds) > 3600) x")" 0
check "catalogue: categories from starter rules" "$(q "select string_agg(app||'/'||domain||'='||category, ',' order by app, domain) from public.activity_items where company_id='$CID' and app in ('microsoft excel','visual studio code','microsoft outlook') or (company_id='$CID' and domain in ('youtube.com','github.com'))")" "google chrome/github.com=development,google chrome/youtube.com=entertainment,microsoft excel/=office,microsoft outlook/=email,visual studio code/=development"

before=$(q "select string_agg(device_id||'/'||hour||'/'||item_id||'/'||active_seconds||'/'||idle_seconds, ',' order by device_id||'/'||hour||'/'||item_id) from public.activity_hourly where device_id like 'k1-dev-%'")
q "select public.rollup_device_range('$CID', 'k1-dev-1', to_timestamp($H), to_timestamp($H + 7200))" >/dev/null
check "idempotent: recomputing a range changes nothing" "$(q "select string_agg(device_id||'/'||hour||'/'||item_id||'/'||active_seconds||'/'||idle_seconds, ',' order by device_id||'/'||hour||'/'||item_id) from public.activity_hourly where device_id like 'k1-dev-%'")" "$before"
check "backfill: rebuilds the same totals" "$(q "select (public.rollup_activity_backfill('$CID', to_timestamp($H - 3600), to_timestamp($H + 10800)) ->> 'devices')::int >= 5")|$(tot k1-dev-1)" "t|3840|900"

q "insert into public.events (device_id, username, company_id, type, ts, data, created_at) values ('k1-dev-3', 'k1-carol', '$CID', 'app_usage', $((H + 180)), '{\"app_name\":\"Slack\"}', now() - interval '90 seconds')" >/dev/null
q "select public.run_activity_rollups()" >/dev/null
check "late arrival: Outlook cut at 3 min, Slack 5 min" "$(item k1-dev-3 'microsoft outlook' '')|$(item k1-dev-3 'slack' '')" "180|0|300|0"

echo "== read API and scope"
TOT="select employee_name||'|'||active_seconds||'|'||idle_seconds||'|'||productive_seconds||'|'||neutral_seconds||'|'||unproductive_seconds||'|'||undefined_seconds from public.employee_activity_totals('$HTS', '$H2TS')"
check "totals: Alice (rated per category)" "$(as_user "$ADMIN_A" "$TOT where employee_name='K1 Alice'")" "K1 Alice|3840|900|1200|0|600|2040"
check "totals: Bob, Carol, Dana (device-bound)" "$(as_user "$ADMIN_A" "select string_agg(employee_name||'='||productive_seconds, ',' order by employee_name) from public.employee_activity_totals('$HTS', '$H2TS') where employee_name in ('K1 Bob','K1 Carol','K1 Dana')")" "K1 Bob=3840,K1 Carol=480,K1 Dana=360"
check "totals: unbound identity reported by username and device" "$(as_user "$ADMIN_A" "select username||'|'||device_id||'|'||active_seconds from public.employee_activity_totals('$HTS', '$H2TS') where username='k1-dave'")" "k1-dave|k1-dev-5|360"
q "insert into public.department_category_ratings (company_id, department_id, category_key, rating) values ('$CID', '$ENG', 'entertainment', 'neutral')" >/dev/null
check "rating: department override applies to its employees" "$(as_user "$ADMIN_A" "$TOT where employee_name='K1 Alice'")" "K1 Alice|3840|900|1200|600|0|2040"
q "update public.classification_rules set category='development' where company_id='$CID' and kind='domain' and lower(pattern)='youtube.com'" >/dev/null
check "reclassify: rule change applies to history without recompute" "$(as_user "$ADMIN_A" "$TOT where employee_name='K1 Alice'")" "K1 Alice|3840|900|1800|0|0|2040"
q "update public.classification_rules set category='entertainment' where company_id='$CID' and kind='domain' and lower(pattern)='youtube.com'" >/dev/null
check "reclassify: rule removal restores the category" "$(q "select category from public.activity_items where company_id='$CID' and domain='youtube.com' and app='google chrome'")" "entertainment"

NAMES="select string_agg(full_name, ',' order by full_name) from public.employees where full_name like 'K1 %'"
check "scope: department manager sees own subtree" "$(as_user "$MGR_ENG" "$NAMES")" "K1 Alice,K1 Bob"
check "scope: department manager totals limited, no unbound" "$(as_user "$MGR_ENG" "select string_agg(coalesce(employee_name, 'unbound:'||username), ',' order by coalesce(employee_name, 'unbound:'||username)) from public.employee_activity_totals('$HTS', '$H2TS') where employee_name like 'K1 %' or username like 'k1-%'")" "K1 Alice,K1 Bob"
check "scope: company-wide manager sees everyone" "$(as_user "$MGR_ALL" "$NAMES")" "K1 Alice,K1 Bob,K1 Carol,K1 Dana"
check "scope: company-wide manager sees unbound identities" "$(as_user "$MGR_ALL" "select count(*) from public.employee_activity_totals('$HTS', '$H2TS') where username='k1-dave'")" 1
check "scope: auditor sees no employees" "$(as_user "$AUDITOR" "select count(*) from public.employees")" 0
check "scope: auditor denied analytics" "$(as_user "$AUDITOR" "select count(*) from public.employee_activity_totals('$HTS', '$H2TS')" | grep -o 'does not include activity analytics')" "does not include activity analytics"
check "tenant: other company admin sees none of our employees" "$(as_user "$ADMIN_B" "select count(*) from public.employees where company_id='$CID'")" 0
check "tenant: other company totals contain none of our data" "$(as_user "$ADMIN_B" "select count(*) from public.employee_activity_totals('$HTS', '$H2TS')")" 0
check "tenant: rollup table not readable directly" "$(as_user "$ADMIN_A" "select count(*) from public.activity_hourly" | grep -o 'permission denied')" "permission denied"
check "rls: manager cannot create employees" "$(as_user "$MGR_ALL" "insert into public.employees (company_id, full_name) values ('$CID', 'K1 Sneaky')" | grep -o 'row-level security')" "row-level security"
check "rls: manager cannot change ratings" "$(as_user "$MGR_ALL" "update public.activity_categories set rating='productive' where company_id='$CID' and key='shopping' returning key")" ""
check "rls: manager cannot read identities" "$(as_user "$MGR_ALL" "select count(*) from public.employee_identities")" 0
check "range: over 366 days rejected" "$(as_user "$ADMIN_A" "select count(*) from public.employee_activity_totals('2024-01-01', '2026-01-01')" | grep -o 'must not exceed 366 days')" "must not exceed 366 days"

check "unbound: lists k1-dave" "$(as_user "$ADMIN_A" "select kind||'|'||value||'|'||array_to_string(device_ids, ',') from public.list_unbound_identities(30) where value='k1-dave'")" "username|k1-dave|k1-dev-5"
check "unbound: manager denied" "$(as_user "$MGR_ALL" "select count(*) from public.list_unbound_identities(30)" | grep -o 'Not allowed')" "Not allowed"
check "bulk create: one employee per new username" "$(as_user "$ADMIN_A" "select public.create_employees_from_identities(array['k1-dave', 'CORP\\k1-erin', 'k1-alice'], '$SALES')")" 2
check "bulk create: repeat creates nothing" "$(as_user "$ADMIN_A" "select public.create_employees_from_identities(array['k1-dave'])")" 0
check "bulk create: DOMAIN\\ prefix dropped from the name" "$(q "select full_name from public.employees e join public.employee_identities i on i.employee_id=e.id where i.value='corp\\k1-erin'")" "k1-erin"
check "bulk create: manager denied" "$(as_user "$MGR_ALL" "select public.create_employees_from_identities(array['k1-zed'])" | grep -o 'Not allowed')" "Not allowed"
check "binding: k1-dave now attributed to an employee" "$(as_user "$ADMIN_A" "select employee_name||'|'||active_seconds from public.employee_activity_totals('$HTS', '$H2TS') where employee_name='k1-dave'")" "k1-dave|360"

echo "== REST, audit, retention"
body=$(jq -nc --arg e admin@spike.local --arg p "$ADMIN_PASSWORD" '{email:$e,password:$p}')
code -X POST "$E/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H "$J" -d "$body" >/dev/null
TOKEN=$(jq -r .access_token "$T/body")
A=(-H "apikey: $ANON_KEY" -H "authorization: Bearer $TOKEN")
check "rest: anon cannot list employees" "$(code "$E/rest/v1/employees?select=id" -H "apikey: $ANON_KEY")" 401
check "rest: admin lists employees" "$(code "$E/rest/v1/employees?select=full_name&full_name=like.K1*" "${A[@]}")" 200
check "rest: admin creates an employee" "$(code -X POST "$E/rest/v1/employees" "${A[@]}" -H "$J" -H 'prefer: return=minimal' -d "{\"company_id\":\"$CID\",\"full_name\":\"K1 Rest\",\"department_id\":\"$SALES\"}")" 201
check "rest: admin cannot create in another company" "$(code -X POST "$E/rest/v1/employees" "${A[@]}" -H "$J" -d "{\"company_id\":\"$BID\",\"full_name\":\"K1 Cross\"}")" 403
check "rest: totals RPC" "$(code -X POST "$E/rest/v1/rpc/employee_activity_totals" "${A[@]}" -H "$J" -d "{\"_from\":\"$HTS\",\"_to\":\"$H2TS\"}")|$(jq -r '[.[] | select(.employee_name=="K1 Alice")][0].active_seconds' "$T/body")" "200|3840"
check "rest: anon denied totals RPC" "$(code -X POST "$E/rest/v1/rpc/employee_activity_totals" -H "apikey: $ANON_KEY" -H "$J" -d "{\"_from\":\"$HTS\",\"_to\":\"$H2TS\"}")" 401
check "rest: rollup status RPC" "$(code -X POST "$E/rest/v1/rpc/activity_rollup_status" "${A[@]}" -H "$J" -d '{}')|$(jq -r '.[0].last_run_at != null' "$T/body")" "200|true"
check "audit: employee, identity, department and rating changes recorded" "$(q "select count(distinct action) from public.audit_events where company_id='$CID' and action in ('employees.insert','employee_identities.insert','departments.insert','department_category_ratings.insert') and occurred_at > now() - interval '10 minutes'")" 4
check "audit: chain still verifies" "$(as_user "$ADMIN_A" "select count(*) from public.verify_audit_chain()")" 0

ITEM=$(q "select id from public.activity_items where company_id='$CID' and app='microsoft excel' and domain=''")
q "insert into public.activity_hourly (company_id, hour, device_id, username, item_id, active_seconds) values ('$CID', to_timestamp((extract(epoch from now())::bigint / 3600 - 500 * 24) * 3600), 'k1-dev-old', '', $ITEM, 10)" >/dev/null
check "retention: rollups older than 400 days purged" "$(q "select public.purge_expired_rows('activity_rollups', 1000) >= 1")|$(q "select count(*) from public.activity_hourly where device_id='k1-dev-old'")" "t|0"
check "retention: activity_rollups accepted as a policy type" "$(q "insert into public.retention_policies (company_id, data_type, retention_days) values ('$BID', 'activity_rollups', 90) returning retention_days")" 90
check "cron: job scheduled every 5 minutes" "$(q "select schedule from cron.job where jobname='activity-rollup'")" "*/5 * * * *"

echo "K1 smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
