#!/usr/bin/env bash
# Only approved people have access (tasks/multi-company.md): a suspended, denied or pending
# administrator, manager, viewer or platform operator reads and changes nothing through the API,
# whatever roles they still hold, and cannot approve themself. Approved people keep working.
# API checks use their own company ("SU Co"); the table sweep runs against the K1-K8 fixtures of
# Spike Co in rolled-back transactions. Test stack only.
. "$(dirname "$0")/env.sh"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
E="http://127.0.0.1:$EDGE_PORT"
MIG="$(cd "$(dirname "$0")/../../.." && pwd)/supabase/migrations/20261206150000_approved_profiles_only.sql"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1" 2>&1; }
J='content-type: application/json'
REASON=$(printf 'suspended users test' | base64 -w0)
login() { jq -nc --arg e "$1" --arg p "$2" '{email:$e,password:$p}' | curl -s -m 15 -X POST "$E/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H "$J" --data-binary @- | jq -r '.access_token // empty'; }
# api <token> <method> <path> [json]: prints the HTTP status, body in $T/su-api.
api() { curl -s -m 20 -o "$T/su-api" -w '%{http_code}' -X "$2" "$E/$3" -H "apikey: $ANON_KEY" -H "authorization: Bearer $1" -H "$J" -H 'prefer: return=representation' -H "x-change-reason: $REASON" ${4:+--data "$4"} || true; }
b() { jq -r "$1" "$T/su-api"; }
rows() { api "$1" GET "$2" >/dev/null; jq -r 'if type=="array" then length else "error" end' "$T/su-api"; } # rows a user can read
# code <HTTP status>: "refused" for any 4xx. Writes that RLS filters to nothing answer 200 with [].
refused() { if [[ "$1" == 4?? ]] || { [[ "$1" == 200 || "$1" == 204 ]] && [[ "$(jq -c . "$T/su-api" 2>/dev/null)" == "[]" ]]; }; then echo refused; else echo "ALLOWED $1"; fi; }
try() { refused "$(api "$@")"; }
cleanup() {
  psql_admin >/dev/null 2>&1 <<'SQL' || true
create temp table su as select id from public.companies where name like 'SU %';
delete from public.settings where company_id in (select id from su); delete from public.app_rules where company_id in (select id from su);
delete from public.devices where company_id in (select id from su);
delete from public.profiles where email like 'su-%@spike.local'; delete from auth.users where email like 'su-%@spike.local';
delete from public.companies where id in (select id from su);
SQL
}
trap cleanup EXIT
cleanup
PW="Su-$(head -c 18 /dev/urandom | base64 -w0 | tr -dc 'A-Za-z0-9')9"
OP=$(login admin@spike.local "$ADMIN_PASSWORD"); [[ -n "$OP" ]] || { echo "operator sign-in failed"; exit 1; }
OP_ID=$(q "select id from auth.users where email='admin@spike.local'")
DEF=$(q "select id from public.companies where is_default")

echo "== a company with approved people"
check "operator creates a company" "$(api "$OP" POST rest/v1/rpc/platform_create_company '{"_name":"SU Co"}')" 200; C=$(b .)
[[ "$C" =~ ^[0-9a-f-]{36}$ ]] || { echo "no company, stopping"; exit 1; }
q "update public.licenses set plan='pro', status='active', expires_at=now()+interval '30 days', max_devices=5, max_seats=20 where company_id='$C'" >/dev/null
declare -A ID TOK
for r in boss admin manager viewer; do
  role=$r; [[ $r == boss ]] && role=admin
  check "operator adds $r" "$(api "$OP" POST functions/v1/admin-create-user "{\"email\":\"su-$r@spike.local\",\"password\":\"$PW\",\"role\":\"$role\",\"company_id\":\"$C\"}")" 200
  ID[$r]=$(b .user_id); TOK[$r]=$(login "su-$r@spike.local" "$PW")
  [[ -n "${TOK[$r]}" ]] || { echo "sign-in failed for $r"; exit 1; }
done
DEV=$(q "insert into public.devices (device_id, company_id) values ('su-dev', '$C') returning id" | head -1)
DEP=$(q "insert into public.departments (company_id, name) values ('$C', 'SU Dept') returning id" | head -1)
q "insert into public.settings (company_id) values ('$C') on conflict do nothing; insert into public.app_rules (company_id, app_name) values ('$C', 'su-app')" >/dev/null
key() { printf '{"company_id":"%s","name":"su-%s","key_prefix":"msk_su","key_hash":"%s"}' "$C" "$1" "$(head -c 32 /dev/urandom | sha256sum | cut -d' ' -f1)"; }
inv() { printf '{"company_id":"%s","email":"su-inv-%s@spike.local","role":"viewer","invited_by":"%s"}' "$C" "$RANDOM$RANDOM" "$1"; }

echo "== approved people work (so the refusals below mean something)"
baseline() { # label
  check "$1: admin reads own company, keys and license" "$(rows "${TOK[admin]}" 'rest/v1/companies?select=id')$(rows "${TOK[admin]}" 'rest/v1/agent_keys?select=id&limit=1')$(rows "${TOK[admin]}" 'rest/v1/licenses?select=id')" 111
  check "$1: admin changes the company" "$(api "${TOK[admin]}" PATCH "rest/v1/companies?id=eq.$C" '{"timezone":"Africa/Cairo"}')" 200
  check "$1: admin creates an agent key" "$(api "${TOK[admin]}" POST rest/v1/agent_keys "$(key "$RANDOM")")" 201
  check "$1: admin edits settings" "$(api "${TOK[admin]}" PATCH "rest/v1/settings?company_id=eq.$C" '{"screenshot_interval":301}' >/dev/null; b length)" 1
  check "$1: admin opens the settings overview" "$(api "${TOK[admin]}" POST rest/v1/rpc/settings_overview '{}')" 200
  check "$1: manager invites and edits devices" "$(api "${TOK[manager]}" POST rest/v1/invitations "$(inv "${ID[manager]}")")$(api "${TOK[manager]}" PATCH "rest/v1/devices?id=eq.$DEV" "{\"department_id\":\"$DEP\"}" >/dev/null; b length)" 2011
  check "$1: viewer reads devices, not keys" "$(rows "${TOK[viewer]}" 'rest/v1/devices?select=id')$(rows "${TOK[viewer]}" 'rest/v1/agent_keys?select=id')" 10
  check "$1: own name can be edited" "$(api "${TOK[viewer]}" PATCH "rest/v1/profiles?user_id=eq.${ID[viewer]}" '{"username":"su viewer"}' >/dev/null; b length)" 1
}
q "insert into public.agent_keys (company_id, name, key_prefix, key_hash) values ('$C', 'su-0', 'msk_su', '$(echo su-0 | sha256sum | cut -d' ' -f1)')" >/dev/null
baseline approved

echo "== suspended, denied and pending: the API"
# Everything in SU Co that a refused write could have changed.
fp() { q "select md5(string_agg(x, '|' order by x)) from (
  select row(c.*)::text x from public.companies c where id='$C' union all select row(t.*)::text from public.profiles t where company_id='$C' or user_id in ('${ID[boss]}','${ID[admin]}','${ID[manager]}','${ID[viewer]}')
  union all select row(t.*)::text from public.user_roles t where company_id='$C' union all select row(t.*)::text from public.agent_keys t where company_id='$C'
  union all select row(t.*)::text from public.invitations t where company_id='$C' union all select row(t.*)::text from public.departments t where company_id='$C'
  union all select row(t.*)::text from public.settings t where company_id='$C' union all select row(t.*)::text from public.app_rules t where company_id='$C'
  union all select row(t.*)::text from public.devices t where company_id='$C' union all select row(t.*)::text from public.branding t where company_id='$C'
  union all select o.name from storage.objects o where o.bucket_id='company-logos' and o.name like '$C/%'
  union all select u.email from auth.users u where u.email like 'su-%') y"; }
logo_try() { refused "$(logo "$1")"; }
logo() { curl -s -m 15 -o "$T/su-api" -w '%{http_code}' -X POST "$E/storage/v1/object/company-logos/$C/su-$RANDOM.png" -H "apikey: $ANON_KEY" -H "authorization: Bearer $1" -H 'content-type: image/png' --data-binary 'x'; }
restore() { # status: puts SU Co's people back (bypassing triggers), the boss approved and the others with that status
  psql_admin >/dev/null <<SQL
begin;
set local session_replication_role = replica;
insert into public.profiles (user_id, email, username, company_id, status)
  select u.id, u.email, split_part(u.email, '@', 1), '$C', case when u.email like 'su-boss@%' then 'approved' else '$1' end
  from auth.users u where u.email in ('su-boss@spike.local', 'su-admin@spike.local', 'su-manager@spike.local', 'su-viewer@spike.local')
  on conflict (user_id) do update set company_id = excluded.company_id, status = excluded.status, username = excluded.username;
delete from public.user_roles where user_id in ('${ID[boss]}', '${ID[admin]}', '${ID[manager]}', '${ID[viewer]}');
insert into public.user_roles (user_id, role, company_id) values ('${ID[boss]}', 'admin', '$C'), ('${ID[admin]}', 'admin', '$C'), ('${ID[manager]}', 'manager', '$C'), ('${ID[viewer]}', 'viewer', '$C');
commit;
SQL
}
for st in suspended denied pending; do
  restore "$st"
  for r in admin manager viewer; do
    t=${TOK[$r]} u=${ID[$r]} before=$(fp) bad=""
    for tbl in companies agent_keys licenses settings departments devices invitations app_rules branding shifts usb_blocked_devices privacy_rules retention_policies screenshot_policies work_schedules activity_categories; do
      n=$(rows "$t" "rest/v1/$tbl?select=*&limit=5"); [[ "$n" == 0 ]] || bad+=" $tbl:$n"
    done
    check "$st $r: reads nothing" "${bad:-none}" none
    check "$st $r: sees only their own profile and roles" "$(rows "$t" 'rest/v1/profiles?select=id')$(rows "$t" "rest/v1/profiles?select=id&user_id=eq.$u")|$(rows "$t" "rest/v1/user_roles?select=id&user_id=neq.$u")" "11|0"
    bad=""
    w() { local what=$1 res; shift; res=$("$@"); [[ "$res" == refused ]] || bad+=" [$what: $res]"; }
    w "change company" try "$t" PATCH "rest/v1/companies?id=eq.$C" "{\"name\":\"SU Hacked $st\"}"
    w "create agent key" try "$t" POST rest/v1/agent_keys "$(key "$st$r")"
    w "revoke agent keys" try "$t" PATCH "rest/v1/agent_keys?company_id=eq.$C" '{"revoked_at":"2026-01-01T00:00:00Z"}'
    w "create department" try "$t" POST rest/v1/departments "{\"company_id\":\"$C\",\"name\":\"su $st $r\"}"
    w "edit settings" try "$t" PATCH "rest/v1/settings?company_id=eq.$C" '{"screenshot_interval":9}'
    w "delete app rule" try "$t" DELETE "rest/v1/app_rules?company_id=eq.$C"
    w "invite" try "$t" POST rest/v1/invitations "$(inv "$u")"
    w "edit device" try "$t" PATCH "rest/v1/devices?id=eq.$DEV" '{"department_id":null}'
    w "edit branding" try "$t" PATCH "rest/v1/branding?company_id=eq.$C" '{"company_name":"hacked"}'
    w "add role" try "$t" POST rest/v1/user_roles "{\"user_id\":\"$u\",\"role\":\"auditor\",\"company_id\":\"$C\"}"
    w "remove a role" try "$t" DELETE "rest/v1/user_roles?user_id=eq.${ID[boss]}"
    w "suspend the other admin" try "$t" PATCH "rest/v1/profiles?user_id=eq.${ID[boss]}" '{"status":"suspended"}'
    w "approve a suspended colleague" try "$t" PATCH "rest/v1/profiles?company_id=eq.$C&user_id=neq.$u" '{"status":"approved"}'
    w "delete a profile" try "$t" DELETE "rest/v1/profiles?user_id=eq.${ID[boss]}"
    w "rename self" try "$t" PATCH "rest/v1/profiles?user_id=eq.$u" '{"username":"someone else"}'
    w "approve self" try "$t" PATCH "rest/v1/profiles?user_id=eq.$u" '{"status":"approved"}'
    w "approve self (upsert)" try "$t" POST 'rest/v1/profiles?on_conflict=user_id' "{\"user_id\":\"$u\",\"company_id\":\"$C\",\"status\":\"approved\"}"
    w "leave the company" try "$t" PATCH "rest/v1/profiles?user_id=eq.$u" '{"company_id":null}'
    w "set up a company" try "$t" POST rest/v1/rpc/setup_company "{\"_user_id\":\"$u\",\"_company_name\":\"SU Own\"}"
    w "upload logo" logo_try "$t"
    w "create user (edge function)" try "$t" POST functions/v1/admin-create-user "{\"email\":\"su-evil@spike.local\",\"password\":\"$PW\",\"role\":\"admin\"}"
    w "evidence (edge function)" try "$t" POST functions/v1/evidence-url '{"screenshot_id":"00000000-0000-4000-8000-000000000000","purpose":"suspended users test"}'
    w "simulate policy (edge function)" try "$t" POST functions/v1/policy-simulate '{"from":"2026-01-01T00:00:00Z","to":"2026-01-02T00:00:00Z"}'
    w "notify status (edge function)" try "$t" GET functions/v1/notify-status
    w "server info (edge function)" try "$t" GET functions/v1/server-info
    w "delete own profile" try "$t" DELETE "rest/v1/profiles?user_id=eq.$u"
    check "$st $r: every write is refused" "${bad:-none}" none
    check "$st $r: nothing changed, status still $st" "$([[ "$(fp)" == "$before" ]] && echo same || echo CHANGED)|$(q "select status from public.profiles where user_id='$u'")" "same|$st"
    # A refused write that went through would spoil the next checks.
    restore "$st"
  done
done
check "a new sign-in does not help" "$(q "update public.profiles set status='suspended' where user_id='${ID[admin]}'" >/dev/null; N=$(login su-admin@spike.local "$PW"); rows "$N" 'rest/v1/agent_keys?select=id')" 0

echo "== only another administrator restores access"
q "update public.profiles set status='suspended' where user_id in ('${ID[admin]}','${ID[manager]}','${ID[viewer]}')" >/dev/null
for r in admin manager viewer; do
  check "approved admin restores $r" "$(api "${TOK[boss]}" PATCH "rest/v1/profiles?user_id=eq.${ID[$r]}" '{"status":"approved"}')" 200
done
baseline restored
check "approved admin suspends through the API" "$(api "${TOK[boss]}" PATCH "rest/v1/profiles?user_id=eq.${ID[admin]}" '{"status":"suspended"}')|$(rows "${TOK[admin]}" 'rest/v1/agent_keys?select=id')" "200|0"
check "approved admin cannot change their own status either" "$(try "${TOK[boss]}" PATCH "rest/v1/profiles?user_id=eq.${ID[boss]}" '{"status":"pending"}')" refused
check "approved admin restores again" "$(api "${TOK[boss]}" PATCH "rest/v1/profiles?user_id=eq.${ID[admin]}" '{"status":"approved"}')" 200

# tx <user id> <status> <sql>: one rolled-back transaction as that user, with that status, moved to Spike Co.
tx() {
  psql_admin -tA <<SQL 2>&1 | grep -vE '^(QUERY|CONTEXT|HINT|DETAIL|LINE)|^ |^$' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /;s/^ERROR:  /ERROR: /' || true
begin;
set local session_replication_role = replica;
update public.profiles set status = '$2', company_id = '$DEF' where user_id = '$1';
update public.user_roles set company_id = '$DEF' where user_id = '$1';
set local session_replication_role = origin;
set local request.jwt.claims to '{"sub":"$1","role":"authenticated"}';
do \$x\$ begin perform set_config('request.headers', '{"x-change-reason":"$REASON"}', true); end \$x\$;
set local role authenticated;
$3
rollback;
SQL
}

echo "== every table: read, change, delete, insert"
SWEEP_SQL=$(cat <<'SQL'
reset role;
create temp table out_ (t text, what text, n bigint); grant all on out_ to authenticated;
create temp table tabs as
  select c.oid, c.relname::text as t, c.oid::regclass::text as rel,
         exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'company_id' and not a.attisdropped) as scoped,
         (select a.attname::text from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attidentity = ''
            and has_column_privilege('authenticated', c.oid, a.attnum, 'UPDATE') order by a.attnum limit 1) as upd,
         (select string_agg(quote_ident(a.attname), ', ' order by a.attnum) from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attgenerated = '') as cols
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition;
-- One existing Spike Co row per table, to try to insert again.
do $$
declare r record;
begin
  for r in select * from tabs loop
    execute format('create temp table %I as select %s from %s %s limit 1', 'copy_' || r.t, r.cols, r.rel,
                   case when r.scoped then format('where company_id = %L', 'DEF_ID') when r.t = 'companies' then format('where id = %L', 'DEF_ID') else '' end);
    execute format('grant select on %I to authenticated', 'copy_' || r.t);
  end loop;
end $$;
grant select on tabs to authenticated;
set local role authenticated;
do $$
declare r record; v bigint; w text; con text;
begin
  for r in select * from tabs order by t loop
    -- Their own profile, roles and operator flag are theirs to read; the plan list is public to signed-in people.
    w := case when r.t in ('profiles', 'user_roles', 'platform_admins') then ' where user_id is distinct from auth.uid()' when r.t = 'subscription_plans' then ' where false' else '' end;
    begin execute format('select count(*) from %s%s', r.rel, w) into v;
      if v > 0 then insert into out_ values (r.t, 'read', v); end if;
    exception when insufficient_privilege then null; end;
    -- Rows that RLS hides give "0 rows" or a privilege error (42501); any other error means a row was reached.
    if r.upd is not null then
      begin execute format('update %s set %2$I = %2$I', r.rel, r.upd); get diagnostics v = row_count;
        if v > 0 then insert into out_ values (r.t, 'change', v); end if;
      exception when insufficient_privilege then null; when others then insert into out_ values (r.t, 'change-error(' || replace(sqlerrm, ' ', '_') || ')', 1); end;
    end if;
    begin execute format('delete from %s', r.rel); get diagnostics v = row_count;
      if v > 0 then insert into out_ values (r.t, 'delete', v); raise exception 'undo' using errcode = 'P0099'; end if;
    exception when insufficient_privilege then null; when sqlstate 'P0099' then insert into out_ values (r.t, 'delete', v);
      when others then insert into out_ values (r.t, 'delete-error(' || replace(sqlerrm, ' ', '_') || ')', 1); end;
    -- RLS checks a new row before constraints do, so a violated constraint means RLS let it in (no constraint name: a trigger refused it).
    begin execute format('insert into %s (%s) overriding system value select %s from %I', r.rel, r.cols, r.cols, 'copy_' || r.t); get diagnostics v = row_count;
      if v > 0 then insert into out_ values (r.t, 'insert', v); end if;
    exception when insufficient_privilege then null; when others then
      get stacked diagnostics con = constraint_name;
      if con <> '' then insert into out_ values (r.t, 'insert(' || con || ')', 1); end if;
    end;
  end loop;
end $$;
reset role;
select 'SWEEP ' || coalesce(string_agg(t || ':' || what || ':' || n, ' ' order by t, what), 'clean') || ' | tables ' || (select count(*) from tabs) || ', reached ' || count(distinct t) from out_;
SQL
)
SWEEP_SQL=${SWEEP_SQL//DEF_ID/$DEF}
sweep() { tx "$1" "$2" "$SWEEP_SQL" | grep -E '^SWEEP|^ERROR' | sed 's/^SWEEP //' | head -1; }
S=$(sweep "${ID[admin]}" approved)
check "the sweep is not vacuous: an approved admin reaches 25+ tables" "$(echo "$S" | sed -nE 's/.*reached ([0-9]+)$/\1/p' | awk '{print ($1>=25)?"yes":"no "$1}')" yes
for st in suspended denied pending; do
  for r in admin manager viewer; do
    S=$(sweep "${ID[$r]}" "$st"); check "$st $r: nothing in any table" "${S%% |*}" clean
  done
  S=$(sweep "$OP_ID" "$st"); check "$st platform operator: nothing in any table" "${S%% |*}" clean
done

echo "== functions that bypass row rules"
denied() { [[ "$1" == ERROR:* || "$1" == f || "$1" == false || "$1" == null || "$1" == 0 || -z "$1" ]] && echo denied || echo "ALLOWED ${1:0:80}"; }
rpc() { tx "$1" "$2" "select coalesce(($3)::text, 'null');" > "$T/su-rpc"; grep -m1 '^ERROR' "$T/su-rpc" || tail -1 "$T/su-rpc"; }
FUNCS=(
  "public.get_user_company_id(auth.uid())" "public.has_role(auth.uid(), 'admin')" "public.has_role(auth.uid(), 'manager')" "public.has_role(auth.uid(), 'viewer')"
  "public.has_any_role(array['admin','manager','viewer']::public.app_role[])" "public.is_default_company_admin()" "public.is_platform_admin()" "public.can_view_monitoring()"
  "public.current_user_license_valid()" "public.has_scoped_access(auth.uid(), '$DEF')" "(select count(*) from public.get_user_department_ids(auth.uid()))"
  "public.settings_overview()" "public.system_status()" "public.storage_estimate()" "public.analytics_gate()" "public.retention_change_preview('events', 30)"
  "(select count(*) from public.uncategorized_items(30))" "(select count(*) from public.list_unbound_identities(30))" "(select count(*) from public.list_activity_categories() c where c <> 'uncategorized')"
  "(select count(*) from public.verify_audit_chain(null, 10))" "(select count(*) from public.get_activity_timeline(now() - interval '7 days', now()))"
  "public.dashboard_summary(now() - interval '7 days', now(), null, null)" "(select count(*) from public.live_status(null))"
  "public.log_audit_event('audit.export')" "public.activate_license('AAAAA-AAAAA-AAAAA-AAAAA')" "public.setup_company(auth.uid(), 'SU X')"
  "public.platform_create_company('SU X')" "(select count(*) from public.platform_license_overview())" "(select has_license from public.get_my_license())" "(select is_platform_admin from public.get_my_license())" "nullif((select used_devices from public.get_my_license()), 0)"
)
for st in suspended denied pending; do
  for who in admin manager viewer operator; do
    u=${ID[$who]:-$OP_ID} bad=""
    for f in "${FUNCS[@]}"; do d=$(denied "$(rpc "$u" "$st" "$f")"); [[ "$d" == denied ]] || bad+=" [$f: $d]"; done
    check "$st $who: every function refuses" "${bad:-none}" none
  done
done
check "approved admin: the same functions answer" "$(rpc "${ID[admin]}" approved "public.get_user_company_id(auth.uid())")|$(rpc "${ID[admin]}" approved "public.has_role(auth.uid(), 'admin')")|$(rpc "${ID[admin]}" approved "(select has_license from public.get_my_license())")|$(rpc "${ID[admin]}" approved "public.current_user_license_valid()")" "$DEF|true|true|true"
check "an unknown status counts as not approved" "$(rpc "${ID[admin]}" weird "public.has_role(auth.uid(), 'admin')")" false

echo "== platform operator"
check "operator (approved) lists subscriptions" "$(api "$OP" POST rest/v1/rpc/platform_license_overview '{}')" 200
check "operator changes a subscription" "$(api "$OP" PATCH "rest/v1/licenses?company_id=eq.$C" '{"notes":"su"}' >/dev/null; b length)" 1
check "operator reads system status and the audit chain" "$(api "$OP" POST rest/v1/rpc/system_status '{}')$(api "$OP" POST rest/v1/rpc/verify_audit_chain '{"_max_rows":10}')" 200200
check "operator is still operator in the console" "$(api "$OP" POST rest/v1/rpc/get_my_license '{}' >/dev/null; b '.[0].is_platform_admin')" true
check "suspended operator cannot change subscriptions" "$(tx "$OP_ID" suspended "with x as (update public.licenses set notes='su' returning 1) select 'n=' || count(*) from x;" | tail -1)" "n=0"
check "suspended operator cannot issue license keys" "$(tx "$OP_ID" suspended "insert into public.license_keys (key_hash, key_prefix, plan, max_seats, duration_days, created_by) values (repeat('a', 64), 'AAAAA', 'pro', 1, 1, auth.uid());" | grep -oE 'row-level security|null value|column' | head -1)" "row-level security"

echo "== the migration can be applied again"
check "re-running changes nothing and gives no error" "$({ echo 'begin;'; cat "$MIG" 2>/dev/null || echo 'select 1/0;'; echo "select 'rerun ok'; rollback;"; } | psql_admin -tA 2>&1 | tail -1)" "rerun ok"

echo "suspended users smoke: $pass passed, $fail failed"; [[ $fail -eq 0 ]]
