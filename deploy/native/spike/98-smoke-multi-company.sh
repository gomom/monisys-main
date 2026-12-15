#!/usr/bin/env bash
# Multi-company profiles (tasks/multi-company.md): the platform operator creates companies and their
# first admin; every company's data, users, devices, branding and subscription are isolated in the
# database and the API; legacy rows without a company move to the default company.
# Uses its own companies ("MC Alpha", "MC Beta") next to the K1-K8 fixtures of Spike Co. Test stack only.
. "$(dirname "$0")/env.sh"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
E="http://127.0.0.1:$EDGE_PORT"
MIG="$(cd "$(dirname "$0")/../../.." && pwd)/supabase/migrations/20261206140000_multi_company.sql"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1" 2>&1; }
J='content-type: application/json'
login() { jq -nc --arg e "$1" --arg p "$2" '{email:$e,password:$p}' | curl -s -m 15 -X POST "$E/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H "$J" --data-binary @- | jq -r '.access_token // empty'; }
# api <token> <method> <path> [json]: prints the HTTP status, body in $T/api.
api() { curl -s -m 20 -o "$T/api" -w '%{http_code}' -X "$2" "$E/$3" -H "apikey: $ANON_KEY" -H "authorization: Bearer $1" -H "$J" -H 'prefer: return=representation' ${4:+--data "$4"} || true; }
b() { jq -r "$1" "$T/api"; }
# as_user <user id> <sql>: one rolled-back transaction as a console user.
as_user() {
  psql_admin -tA -c "begin" -c "set local role authenticated" -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" -c "$2" -c "rollback" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^ROLLBACK$\|^HINT:\|^DETAIL:' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /' || true
}
reg() { # agent key, device -> HTTP status; sends an event and a screenshot
  local n; n=$(date +%s)
  curl -s -m 30 -o "$T/reg" -w '%{http_code}' -X POST "$E/functions/v1/agent-ingest" -H "x-api-key: $1" -H "$J" \
    --data "{\"device_id\":\"$2\",\"username\":\"mc-user\",\"events\":[{\"type\":\"app\",\"ts\":$n,\"data\":{\"app\":\"Terminal\"}},{\"type\":\"screenshot\",\"ts\":$n,\"data\":{\"image_base64\":\"$(printf '\xff\xd8\xff\xe0\x00\x10JFIF\x00mc' | base64 -w0)\"}}]}"
}
mkkey() {
  local k; k="msk_$(head -c 32 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')"
  q "insert into public.agent_keys (company_id, name, key_prefix, key_hash) values ('$1', 'mc', '${k:0:8}', '$(printf '%s' "$k" | sha256sum | cut -d' ' -f1)')" >/dev/null; echo "$k"
}
cleanup() {
  psql_admin >/dev/null 2>&1 <<'SQL' || true
create temp table mc as select id from public.companies where name like 'MC %';
delete from public.events where company_id in (select id from mc); delete from public.alerts where company_id in (select id from mc);
delete from public.screenshots where company_id in (select id from mc); delete from public.usb_events where company_id in (select id from mc);
delete from public.devices where company_id in (select id from mc);
delete from public.profiles where email like 'mc-%@spike.local'; delete from auth.users where email like 'mc-%@spike.local';
delete from public.companies where id in (select id from mc);
SQL
}
trap cleanup EXIT
cleanup
PW="Mc-$(head -c 18 /dev/urandom | base64 -w0 | tr -dc 'A-Za-z0-9')9"
OP=$(login admin@spike.local "$ADMIN_PASSWORD"); [[ -n "$OP" ]] || { echo "operator sign-in failed"; exit 1; }
OP_ID=$(q "select id from auth.users where email='admin@spike.local'")
DEF=$(q "select id from public.companies where name='Spike Co'")

echo "== default company"
check "exactly one default company" "$(q "select count(*) from public.companies where is_default")" 1
check "it is the original company" "$(q "select name from public.companies where is_default")" "Spike Co"
check "a second default is impossible" "$(q "insert into public.companies (name, is_default) values ('MC Nope', true)" | grep -oE 'duplicate key' | head -1)" "duplicate key"
check "no row is left without a company" "$(q "select (select count(*) from public.devices where company_id is null) + (select count(*) from public.events where company_id is null) + (select count(*) from public.sessions where company_id is null) + (select count(*) from public.screenshots where company_id is null) + (select count(*) from public.alerts where company_id is null) + (select count(*) from public.usb_events where company_id is null)")" 0
check "new rows must have a company" "$(q "insert into public.devices (device_id) values ('mc-null')" | grep -oE 'violates not-null' | head -1)" "violates not-null"

echo "== creating companies"
check "operator creates a company" "$(api "$OP" POST rest/v1/rpc/platform_create_company '{"_name":"MC Alpha"}')" 200; A=$(b .)
check "and a second one" "$(api "$OP" POST rest/v1/rpc/platform_create_company '{"_name":"  MC Beta  "}')" 200; B=$(b .)
check "the name is trimmed" "$(q "select name from public.companies where id='$B'")" "MC Beta"
check "each gets its own trial subscription" "$(q "select string_agg(plan||'/'||status, ',') from public.licenses where company_id in ('$A','$B')")" "starter/trial,starter/trial"
check "duplicate name refused, any case" "$(api "$OP" POST rest/v1/rpc/platform_create_company '{"_name":"mc alpha"}')" 409
check "empty and overlong names refused" "$(api "$OP" POST rest/v1/rpc/platform_create_company '{"_name":"   "}')$(api "$OP" POST rest/v1/rpc/platform_create_company "{\"_name\":\"$(printf 'x%.0s' $(seq 121))\"}")" 400400
check "creation is in the audit log" "$(q "select count(*) from public.audit_events where action='company.create' and target_id in ('$A','$B')")" 2
check "anonymous cannot create" "$(curl -s -m 15 -o /dev/null -w '%{http_code}' -X POST "$E/rest/v1/rpc/platform_create_company" -H "apikey: $ANON_KEY" -H "$J" -d '{"_name":"MC X"}')" 401

echo "== each company's own users"
newuser() { api "$1" POST functions/v1/admin-create-user "{\"email\":\"$2\",\"password\":\"$PW\",\"role\":\"$3\",\"company_id\":\"$4\"}"; }
check "operator adds Alpha's first admin" "$(newuser "$OP" mc-alpha@spike.local admin "$A")" 200; UA=$(b .user_id)
check "operator adds Beta's first admin" "$(newuser "$OP" mc-beta@spike.local admin "$B")" 200; UB=$(b .user_id)
check "they belong to their own company" "$(q "select count(*) from public.profiles p join public.user_roles r using (user_id) where (p.user_id, p.company_id, r.company_id, r.role::text, p.status) in (('$UA','$A','$A','admin','approved'), ('$UB','$B','$B','admin','approved'))")" 2
check "operator cannot use an unknown company" "$(newuser "$OP" mc-x@spike.local admin 00000000-0000-4000-8000-000000000000)" 404
TA=$(login mc-alpha@spike.local "$PW"); TB=$(login mc-beta@spike.local "$PW")
check "both can sign in" "$([[ -n "$TA" && -n "$TB" ]] && echo yes)" yes
check "Alpha's admin adds a user to Alpha" "$(newuser "$TA" mc-alpha2@spike.local viewer "$A")" 200
check "Alpha's admin cannot add a user to Beta" "$(newuser "$TA" mc-evil@spike.local admin "$B")" 403
check "Alpha's admin cannot create companies (RPC)" "$(api "$TA" POST rest/v1/rpc/platform_create_company '{"_name":"MC Evil"}')" 403
check "Alpha's admin cannot create companies (table)" "$(api "$TA" POST rest/v1/companies '{"name":"MC Evil"}')" 403
check "Alpha's admin cannot list companies' subscriptions" "$(api "$TA" POST rest/v1/rpc/platform_license_overview '{}')" 403
check "Alpha's admin cannot become the default company" "$(api "$TA" PATCH "rest/v1/companies?id=eq.$A" '{"is_default":true}')|$(q "select is_default from public.companies where id='$A'")" "403|f"
check "Alpha's admin can still rename Alpha's time zone" "$(api "$TA" PATCH "rest/v1/companies?id=eq.$A" '{"timezone":"Africa/Cairo"}')" 200
check "Alpha's admin sees only Alpha" "$(api "$TA" GET 'rest/v1/companies?select=name' >/dev/null; b '[.[].name]|join(",")')" "MC Alpha"
check "Alpha's admin sees only Alpha's users" "$(api "$TA" GET 'rest/v1/profiles?select=email&order=email' >/dev/null; b '[.[].email]|join(",")')" "mc-alpha2@spike.local,mc-alpha@spike.local"
check "Alpha's admin cannot move to Beta" "$(api "$TA" PATCH "rest/v1/profiles?user_id=eq.$UA" "{\"company_id\":\"$B\"}" >/dev/null; q "select company_id='$A' from public.profiles where user_id='$UA'")" t
check "Alpha's admin cannot grant themself a role in Beta" "$(api "$TA" POST rest/v1/user_roles "{\"user_id\":\"$UA\",\"role\":\"admin\",\"company_id\":\"$B\"}" >/dev/null; q "select count(*) from public.user_roles where user_id='$UA' and company_id='$B'")" 0
check "a name lookup never crosses companies: operator sees no Alpha users" "$(api "$OP" GET 'rest/v1/profiles?select=email&email=like.mc-*' >/dev/null; b length)" 0

echo "== each company's own devices"
KA=$(mkkey "$A"); KB=$(mkkey "$B"); q "update public.licenses set plan='pro', status='active', expires_at=now()+interval '30 days', max_devices=3 where company_id in ('$A','$B')" >/dev/null
check "the same device id can register in both companies" "$(reg "$KA" mc-shared)$(reg "$KB" mc-shared)" 200200
check "as two separate devices" "$(q "select count(*) from public.devices where device_id='mc-shared' and company_id in ('$A','$B')")" 2
check "Alpha sees one, its own" "$(api "$TA" GET 'rest/v1/devices?select=company_id&device_id=eq.mc-shared' >/dev/null; b '[.[].company_id]|join(",")')" "$A"
check "events stay apart" "$(api "$TA" GET 'rest/v1/events?select=company_id' >/dev/null; b '[.[].company_id]|unique|join(",")')" "$A"
check "Beta's agent key cannot claim Alpha" "$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST "$E/functions/v1/agent-ingest" -H "x-api-key: $KB" -H "$J" -d "{\"device_id\":\"mc-y\",\"username\":\"u\",\"company_id\":\"$A\",\"events\":[]}")" 403
check "policy bundle works for a shared device id" "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$E/functions/v1/policy-bundle?device_id=mc-shared" -H "x-api-key: $KB")" 200
check "Alpha cannot delete Beta's device" "$(api "$TA" DELETE "rest/v1/devices?company_id=eq.$B" >/dev/null; q "select count(*) from public.devices where company_id='$B'")" 1
check "Alpha removing its device leaves Beta's" "$(api "$TA" DELETE 'rest/v1/devices?device_id=eq.mc-shared' >/dev/null; q "select company_id from public.devices where device_id='mc-shared'")" "$B"
reg "$KA" mc-shared >/dev/null

echo "== each company's own subscription"
check "limits are per company" "$(reg "$KA" mc-a2)$(reg "$KA" mc-a3)$(reg "$KA" mc-a4)$(reg "$KB" mc-b2)" 200200402200
q "update public.licenses set expires_at=now()-interval '1 minute' where company_id='$A'" >/dev/null
check "Alpha expired: refused; Beta works" "$(reg "$KA" mc-shared)$(reg "$KB" mc-shared)" 402200
check "Alpha expired: its console shows no devices; Beta's does" "$(api "$TA" GET 'rest/v1/devices?select=id' >/dev/null; b length)|$(api "$TB" GET 'rest/v1/devices?select=id' >/dev/null; b length)" "0|2"
q "update public.licenses set expires_at=now()+interval '30 days' where company_id='$A'" >/dev/null
check "Alpha's admin reads only Alpha's license" "$(api "$TA" GET 'rest/v1/licenses?select=company_id' >/dev/null; b '[.[].company_id]|join(",")')" "$A"

echo "== evidence files"
SB=$(q "select id from public.screenshots where company_id='$B' limit 1"); PB=$(q "select image_url from public.screenshots where id='$SB'")
check "Beta has a stored screenshot" "$(q "select count(*)>0 from storage.objects where bucket_id='screenshots' and name='$PB'")" t
ev() { api "$1" POST functions/v1/evidence-url "{\"screenshot_id\":\"$SB\",\"purpose\":\"multi company test\"}"; }
check "Beta's admin can open it" "$(ev "$TB")" 200
check "Alpha's admin cannot" "$(ev "$TA")" 404
check "the operator cannot either" "$(ev "$OP")" 404
check "not through the storage API" "$(curl -s -m 15 -o /dev/null -w '%{http_code}' "$E/storage/v1/object/authenticated/screenshots/$PB" -H "apikey: $ANON_KEY" -H "authorization: Bearer $TA")" 400
# Attack: register a device whose id is Beta's company id, to pass as the owner of Beta's folder.
q "delete from public.devices where company_id='$A' and device_id='mc-a3'" >/dev/null
check "attack: a device named like Beta's id registers" "$(reg "$KA" "$B")" 200
check "attack: it does not open Beta's files" "$(q "select public.screenshot_object_in_user_company('$PB', '$UA')")" f
check "attack: it does not delete Beta's files" "$(as_user "$UA" "select set_config('storage.allow_delete_query','true',true); with d as (delete from storage.objects where name = '$PB' returning 1) select 'deleted ' || count(*) from d" | grep -oE 'deleted [0-9]+|ERROR.*' | head -1)" "deleted 0"
check "own files still recognised" "$(q "select public.screenshot_object_in_user_company('$PB', '$UB')")" t

echo "== each company's own branding"
check "Alpha has exactly one branding row, with its name" "$(api "$TA" GET 'rest/v1/branding?select=company_name' >/dev/null; b '[.[].company_name]|join(",")')" "MC Alpha"
check "Alpha edits its branding" "$(api "$TA" PATCH "rest/v1/branding?company_id=eq.$A" '{"company_name":"Alpha Inc"}')" 200
check "an unfiltered edit touches only Alpha" "$(api "$TA" PATCH 'rest/v1/branding?id=not.is.null' '{"primary_color":"1 2% 3%"}' >/dev/null; q "select count(*) from public.branding where primary_color='1 2% 3%'")" 1
check "Alpha cannot hand its row to Beta" "$(api "$TA" PATCH "rest/v1/branding?company_id=eq.$A" "{\"company_id\":\"$B\"}" >/dev/null; q "select company_name from public.branding where company_id='$B'")" "MC Beta"
check "the default company kept its branding" "$(q "select count(*) from public.branding where company_id='$DEF'")" 1
up() { curl -s -m 15 -o /dev/null -w '%{http_code}' -X POST "$E/storage/v1/object/company-logos/$2" -H "apikey: $ANON_KEY" -H "authorization: Bearer $1" -H 'content-type: image/png' --data-binary 'x'; }
check "logo: own folder yes, Beta's and the shared folder no" "$(up "$TA" "$A/mc.png")$(up "$TA" "$B/mc.png")$(up "$TA" branding/mc.png)" 200400400

echo "== people who signed up without an invitation"
PU=$(q "insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', 'mc-pending@spike.local', now(), now()) returning id" | head -1)
check "they start pending, without a company" "$(q "select status||'/'||coalesce(company_id::text,'none') from public.profiles where user_id='$PU'")" "pending/none"
check "another company's admin does not see them" "$(api "$TA" GET "rest/v1/profiles?user_id=eq.$PU" >/dev/null; b length)" 0
check "cannot claim them" "$(api "$TA" PATCH "rest/v1/profiles?user_id=eq.$PU" "{\"company_id\":\"$A\",\"status\":\"approved\"}" >/dev/null; q "select coalesce(company_id::text,'none') from public.profiles where user_id='$PU'")" none
check "cannot delete them or their role" "$(api "$TA" DELETE "rest/v1/profiles?user_id=eq.$PU" >/dev/null; api "$TA" DELETE "rest/v1/user_roles?user_id=eq.$PU" >/dev/null; q "select (select count(*) from public.profiles where user_id='$PU') + (select count(*) from public.user_roles where user_id='$PU')")" 2
check "the default company's admin still does" "$(api "$OP" GET "rest/v1/profiles?user_id=eq.$PU" >/dev/null; b length)" 1
check "and can approve them" "$(api "$OP" PATCH "rest/v1/profiles?user_id=eq.$PU" "{\"company_id\":\"$DEF\",\"status\":\"approved\"}")" 200
q "update public.profiles set company_id=null, status='pending' where user_id='$PU'" >/dev/null
check "settings overview counts them only for the default company" "$(as_user "$UA" "select public.settings_overview() #>> '{users,pending}'" | tail -1)|$(as_user "$OP_ID" "select (public.settings_overview() #>> '{users,pending}')::int >= 1" | tail -1)" "0|t"
check "settings overview shows Alpha's own branding" "$(as_user "$UA" "select public.settings_overview() #>> '{branding,name}'" | tail -1)" "Alpha Inc"

# Rows of Beta in tables the other fixtures leave empty, so the checks below have something to reach.
psql_admin >/dev/null <<SQL
begin;
set local session_replication_role = replica;
insert into public.employees (id, company_id, full_name) values ('cccccccc-0000-4000-8000-000000000001', '$B', 'MC Victim');
insert into public.offline_activities (id, company_id, employee_id, start_at, end_at, kind, note) values ('cccccccc-0000-4000-8000-000000000002', '$B', 'cccccccc-0000-4000-8000-000000000001', now() - interval '2 hours', now() - interval '1 hour', 'meeting', 'victim note');
insert into public.notification_channels (id, company_id, name, kind, webhook_url) values ('cccccccc-0000-4000-8000-000000000003', '$B', 'MC hook', 'webhook', 'https://hook.example/mc');
insert into public.work_schedules (company_id, name, start_time, end_time) values ('$B', 'MC schedule', '09:00', '17:00');
insert into public.work_calendar_days (company_id, day, name, kind) values ('$B', '2027-01-01', 'MC holiday', 'holiday');
insert into public.storage_targets (id, company_id, name, target_type, path, event_source, sensor_device_id, event_categories) values ('cccccccc-0000-4000-8000-000000000004', '$B', 'MC target', 'local', '/srv/mc', 'endpoint_sensor', 'mc-b2', array['create']);
commit;
SQL

echo "== every table: read, change, delete and move across companies"
# Alpha's admin against everything that belongs to anyone else (Spike Co has rows from all fixtures).
sweep() { # user id, own company, comma list of tables the user may read across companies, [operator: ignore rows without a company]
  local op="${4:-is distinct from}"
  psql_admin -tA <<SQL 2>&1 | grep '^SWEEP' | sed 's/^SWEEP //'
begin;
create temp table sweep_out (t text, what text, n bigint); grant all on sweep_out to authenticated;
create temp table tabs as select c.oid::regclass::text as t, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %s where company_id $op %L', c.oid::regclass, '$2'), false, true, '')))[1]::text::bigint as foreign_rows
  from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attname = 'company_id' and not a.attisdropped
  where n.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition;
grant select on tabs to authenticated;
set local request.jwt.claims to '{"sub":"$1","role":"authenticated"}';
select set_config('request.headers', '{"x-change-reason":"$(printf 'cross company sweep' | base64 -w0)"}', true);
set local role authenticated;
do \$\$
declare r record; v bigint;
begin
  for r in select t from tabs loop
    begin execute format('select count(*) from %s where company_id $op %L', r.t, '$2') into v;
      if v > 0 and r.t <> all (string_to_array('$3', ',')) then insert into sweep_out values (r.t, 'read', v); end if;
    exception when insufficient_privilege then null; end;
    begin execute format('update %s set company_id = company_id where company_id $op %L', r.t, '$2'); get diagnostics v = row_count;
      if v > 0 and r.t <> all (string_to_array('$3', ',')) then insert into sweep_out values (r.t, 'change', v); end if;
    -- Rows that RLS hides give "0 rows"; any error other than a missing table privilege means a row was reached.
    exception when others then if sqlerrm !~ '^permission denied for' then insert into sweep_out values (r.t, 'change-error(' || replace(sqlerrm, ' ', '_') || ')', 1); end if; end;
    begin execute format('delete from %s where company_id $op %L', r.t, '$2'); get diagnostics v = row_count;
      if v > 0 then insert into sweep_out values (r.t, 'delete', v); end if;
    exception when others then if sqlerrm !~ '^permission denied for' then insert into sweep_out values (r.t, 'delete-error(' || replace(sqlerrm, ' ', '_') || ')', 1); end if; end;
    begin execute format('update %s set company_id = %L where company_id = %L', r.t, '$DEF', '$2'); get diagnostics v = row_count;
      if v > 0 and '$2' <> '$DEF' then insert into sweep_out values (r.t, 'move', v); end if;
    exception when others then null; end;
  end loop;
end \$\$;
reset role;
select 'SWEEP ' || coalesce(string_agg(t || ':' || what || ':' || n, ' '), 'clean') || ' | tables ' || (select count(*) from tabs) || ', with foreign rows ' || (select count(*) from tabs where foreign_rows > 0) from sweep_out;
rollback;
SQL
}
S=$(sweep "$UA" "$A" ""); echo "      Alpha's admin: $S"
check "Alpha's admin: nothing crosses in any table" "${S%% |*}" clean
check "the sweep is not vacuous (other companies' rows in 25+ tables)" "$(echo "$S" | sed -E 's/.*foreign rows ([0-9]+).*/\1/' | awk '{print ($1>=25)?"yes":"no"}')" yes
S=$(sweep "$OP_ID" "$DEF" "licenses" "<>"); echo "      platform operator: $S"
check "the operator manages licenses but reads no other company's data" "${S%% |*}" clean
S=$(sweep "$(q "select user_id from public.profiles where email='mc-alpha2@spike.local'")" "$A" ""); echo "      Alpha's viewer: $S"
check "Alpha's viewer: nothing crosses" "${S%% |*}" clean
S=$(sweep "$PU" "00000000-0000-4000-8000-000000000000" "profiles,user_roles"); echo "      pending person: $S"
check "a pending person sees no company at all" "${S%% |*}" clean

echo "== functions that take another company's ids (they bypass row rules, so they must check themselves)"
id_of() { q "select id from public.$1 where company_id='$DEF' limit 1" | head -1; }
EMP=cccccccc-0000-4000-8000-000000000001; OFF=cccccccc-0000-4000-8000-000000000002; CH=cccccccc-0000-4000-8000-000000000003; ST=cccccccc-0000-4000-8000-000000000004; DLP=$(id_of dlp_policies); RS=$(id_of report_schedules)
AI=$(id_of activity_items); DEP=$(id_of departments); AUD=$(q "select max(id) from public.audit_events where company_id='$DEF' and action='retention_policies.update'")
Z=00000000-0000-4000-8000-000000000000
before=$(q "select md5(string_agg(x, '')) from (select row(t.*)::text x from public.offline_activities t union all select row(t.*)::text from public.dlp_policies t union all select row(t.id, t.company_id, t.name)::text from public.notification_channels t union all select row(t.*)::text from public.activity_items t where company_id='$DEF' order by 1) y")
check "the targets exist" "$([[ -n "$DLP" && -n "$RS" && -n "$AI" && -n "$AUD" && -n "$DEP" ]] && echo yes)$(q "select (select count(*) from public.offline_activities where id='$OFF') + (select count(*) from public.notification_channels where id='$CH') + (select count(*) from public.storage_targets where id='$ST')")" yes3
rpc() { as_user "$UA" "select coalesce(($1)::text, 'null')" | tail -1 | cut -c1-90; }
denied() { [[ "$1" == ERROR:* || "$1" == f || "$1" == false || "$1" == null || "$1" == 0 || -z "$1" ]] && echo denied || echo "ALLOWED: $1"; }
check "employee in scope" "$(denied "$(rpc "public.employee_in_scope('${EMP:-$Z}')")")" denied
check "manage employee" "$(denied "$(rpc "public.can_manage_employee('${EMP:-$Z}')")")" denied
check "decide an offline activity" "$(denied "$(rpc "public.decide_offline_activity('${OFF:-$Z}', true, 'cross')")")" denied
check "approve a DLP policy" "$(denied "$(rpc "public.approve_dlp_policy('${DLP:-$Z}', 1)")")" denied
check "rotate a webhook secret" "$(denied "$(rpc "public.rotate_webhook_secret('${CH:-$Z}')")")" denied
check "send a test notification" "$(denied "$(rpc "public.send_test_notification('${CH:-$Z}')")")" denied
check "send a report now" "$(denied "$(rpc "public.send_report_now('${RS:-$Z}')")")" denied
check "test a storage target" "$(denied "$(rpc "public.request_storage_target_test(null, '${ST:-$Z}')")")" denied
check "categorise another company's apps" "$(denied "$(rpc "public.categorize_items(array[${AI:-0}]::bigint[], 'entertainment')")")" denied
check "undo another company's change" "$(denied "$(rpc "public.revert_setting_change(${AUD:-0}, 'cross company try')")")" denied
check "compare another company's employees" "$(as_user "$UA" "select public.productivity_compare(current_date - 7, current_date, 'employee', array['${EMP:-$Z}']::uuid[])::text" | grep -c 'MC Victim' || true)" 0
check "timeline of another company's devices" "$(as_user "$UA" "select 'n=' || count(*) from public.get_activity_timeline(now() - interval '30 days', now(), (select array['spike-dev-01','k1-dev-1']), null, null, null, null, null, null, 100)" | tail -1)" "n=0"
check "live status shows only own devices" "$(as_user "$UA" "select public.live_status(null)::text" | grep -cE 'spike-dev|K1 ' || true)" 0
check "dashboard for another company's department is empty or refused" "$(as_user "$UA" "select public.dashboard_summary(now() - interval '7 days', now(), '${DEP:-$Z}', null)::text" | grep -cE 'K1 |spike-dev' || true)" 0
check "nothing changed in the other company" "$(q "select md5(string_agg(x, '')) from (select row(t.*)::text x from public.offline_activities t union all select row(t.*)::text from public.dlp_policies t union all select row(t.id, t.company_id, t.name)::text from public.notification_channels t union all select row(t.*)::text from public.activity_items t where company_id='$DEF' order by 1) y")" "$before"

echo "== migrating a single-company installation"
mig() { # legacy rows without a company, then the migration again; everything rolled back
  { cat <<SQL
\set ON_ERROR_STOP on
begin;
alter table public.devices alter column company_id drop not null; alter table public.events alter column company_id drop not null;
alter table public.sessions alter column company_id drop not null; alter table public.alerts alter column company_id drop not null;
alter table public.usb_events alter column company_id drop not null; alter table public.screenshots alter column company_id drop not null;
set local session_replication_role = replica;
insert into public.devices (device_id, company_id) select 'mc-legacy-' || g, null from generate_series(1, 4) g;
insert into public.events (device_id, username, type, ts, data, company_id) values ('mc-legacy-1', 'u', 'app_usage', 1, '{}', null), ('mc-b2', 'u', 'app_usage', 1, '{"mc":1}', null);
insert into public.sessions (device_id, username, company_id) values ('mc-legacy-1', 'u', null);
insert into public.screenshots (device_id, username, image_url, ts, company_id) values ('mc-legacy-1', 'u', 'https://x.example/mc.png', 1, null);
update public.profiles set status = 'approved', company_id = null where user_id = '$PU';
update public.licenses set max_devices = 1, max_seats = 1 where company_id = '$DEF';
set local session_replication_role = origin;
SQL
    cat "$MIG"
    cat <<SQL
select 'M1 ' || count(*) from public.devices where device_id like 'mc-legacy-%' and company_id = '$DEF';
select 'M2 ' || count(*) from public.events where device_id = 'mc-legacy-1' and company_id = '$DEF';
select 'M3 ' || count(*) from public.events where device_id = 'mc-b2' and data ? 'mc' and company_id = '$B';
select 'M4 ' || (select count(*) from public.sessions where device_id='mc-legacy-1' and company_id='$DEF') || (select count(*) from public.screenshots where device_id='mc-legacy-1' and company_id='$DEF');
select 'M5 ' || (company_id = '$DEF') from public.profiles where user_id = '$PU';
select 'M6 ' || (max_devices >= (select count(*) from public.devices d where d.company_id = '$DEF')) from public.licenses where company_id = '$DEF';
select 'M7 ' || count(*) from public.companies where is_default;
select 'M8 ' || count(*) from information_schema.columns where table_schema='public' and column_name='company_id' and is_nullable='NO' and table_name in ('devices','events','sessions','alerts','usb_events','screenshots');
rollback;
SQL
  } | psql_admin -tA 2>&1
}
mig > "$T/mig" || true; m() { sed -n "s/^M$1 //p" "$T/mig"; }
grep -E '^psql:.*ERROR|^ERROR' "$T/mig" | head -3 || true
check "legacy devices move to the default company, even past its limit" "$(m 1)" 4
check "legacy events, sessions and screenshots too" "$(m 2)/$(m 4)" 1/11
check "rows of a device that has a company go to that company" "$(m 3)" 1
check "approved people without a company too" "$(m 5)" true
check "the default company is not left over its device limit" "$(m 6)" true
check "still one default; columns required again" "$(m 7)/$(m 8)" 1/6

echo "multi-company smoke: $pass passed, $fail failed"; [[ $fail -eq 0 ]]
