#!/usr/bin/env bash
# K7 checks (tasks/k7-self-monitoring.md): raw monitoring data readable by staff roles only (employee,
# role-less and pending accounts denied), the employee portal functions return the caller's own
# data only and match the staff views, offline-time requests by the employee with the decision rules,
# and nothing new for staff. Uses the K1 fixtures (runs 80-smoke-k1.sh first). Spike / test stack only.
. "$(dirname "$0")/env.sh"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
as_user() {
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" -c "$2" -c "commit" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^COMMIT$\|^ROLLBACK$' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /' || true
}

bash "$(dirname "$0")/80-smoke-k1.sh" > "$T/k1.log" 2>&1 || { echo "K1 fixtures failed:"; tail -5 "$T/k1.log"; exit 1; }
CID=$(q "select id from public.companies where name='Spike Co'")
BID=$(q "select id from public.companies where name='K1 Other Co'")
uid() { q "select id from auth.users where email='$1'"; }
ADMIN=$(uid k1-admin-a@spike.local); MGR_ENG=$(uid k1-mgr-eng@spike.local); MGR_ALL=$(uid k1-mgr-all@spike.local); AUDITOR=$(uid k1-auditor@spike.local)
emp() { q "select id from public.employees where company_id='$CID' and full_name='$1'"; }
ALICE=$(emp "K1 Alice"); BOB=$(emp "K1 Bob"); CAROL=$(emp "K1 Carol")
H=$(( $(date +%s) / 3600 * 3600 - 3 * 86400 ))

mkuser() { # email, company, profile status, role-or-empty -> user id
  local id; id=$(q "insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
                    values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', '$1', now(), now()) returning id")
  psql_admin >/dev/null <<SQL
insert into public.profiles (user_id, email, company_id, status) values ('$id', '$1', '$2', '$3')
  on conflict (user_id) do update set company_id = excluded.company_id, status = excluded.status;
delete from public.user_roles where user_id = '$id';
SQL
  [[ -n "$4" ]] && q "insert into public.user_roles (user_id, role, company_id) values ('$id', '$4', '$2')" >/dev/null
  echo "$id"
}
q "delete from public.offline_activities where company_id = '$CID'; update public.employees set user_id = null where company_id = '$CID'" >/dev/null
q "delete from public.profiles where email like 'k7-%@spike.local'; delete from auth.users where email like 'k7-%@spike.local'" >/dev/null
EMP_A=$(mkuser k7-alice@spike.local "$CID" approved employee)       # Alice's own account
EMP_X=$(mkuser k7-unlinked@spike.local "$CID" approved employee)    # employee role, not linked
NOROLE=$(mkuser k7-norole@spike.local "$CID" approved "")           # approved, no role
PENDING=$(mkuser k7-pending@spike.local "$CID" pending viewer)      # invited, waiting for a seat
VIEWER=$(mkuser k7-viewer@spike.local "$CID" approved viewer)
q "update public.employees set user_id = '$EMP_A' where id = '$ALICE'" >/dev/null
# Raw rows in every table the gate covers.
q "insert into public.alerts (device_id, type, severity, message, username, company_id, ts) values ('k1-dev-1', 'idle', 'low', 'k7', 'k1-alice', '$CID', $H)" >/dev/null
q "insert into public.sessions (device_id, company_id, username, login_time) values ('k1-dev-1', '$CID', 'k1-alice', to_timestamp($H))" >/dev/null
q "insert into public.usb_events (device_id, company_id, ts) values ('k1-dev-1', '$CID', $H)" >/dev/null

echo "== raw data: staff only"
for t in events alerts sessions devices usb_events activity_items; do
  n=$(q "select count(*) from public.$t where company_id = '$CID'")
  # Auditors: no raw data since K8 (tasks/k8-open-items.md).
  check "$t: admin, viewer, manager unchanged ($n rows); auditor none (K8)" \
    "$(as_user "$ADMIN" "select count(*) from public.$t")|$(as_user "$VIEWER" "select count(*) from public.$t")|$(as_user "$MGR_ENG" "select count(*) from public.$t")|$(as_user "$AUDITOR" "select count(*) from public.$t")" "$n|$n|$n|0"
  check "$t: employee, role-less and pending accounts see nothing" \
    "$(as_user "$EMP_A" "select count(*) from public.$t")|$(as_user "$NOROLE" "select count(*) from public.$t")|$(as_user "$PENDING" "select count(*) from public.$t")" "0|0|0"
done
check "profiles: employee sees only own profile" "$(as_user "$EMP_A" "select string_agg(email, ',') from public.profiles")" "k7-alice@spike.local"
check "profiles: staff still see colleagues" "$(as_user "$VIEWER" "select count(*) > 5 from public.profiles")" t
check "employees: employee reads only own record" "$(as_user "$EMP_A" "select string_agg(full_name, ',') from public.employees")" "K1 Alice"
check "employees: unlinked employee account reads none" "$(as_user "$EMP_X" "select count(*) from public.employees")" 0
check "screenshots, identities, audit: employee sees nothing" \
  "$(as_user "$EMP_A" "select (select count(*) from public.screenshots) + (select count(*) from public.employee_identities) + (select count(*) from public.audit_events) + (select count(*) from public.activity_events)")" 0
check "analytics RPCs: employee denied" \
  "$(as_user "$EMP_A" "select public.dashboard_summary(to_timestamp($H), to_timestamp($H + 7200))" | grep -o 'does not include activity analytics')|$(as_user "$EMP_A" "select public.activity_lanes(current_date - 3)" | grep -o 'does not include activity analytics')|$(as_user "$EMP_A" "select count(*) from public.employee_activity_totals(to_timestamp($H), to_timestamp($H + 7200))" | grep -o 'does not include activity analytics\|^0$')" \
  "does not include activity analytics|does not include activity analytics|does not include activity analytics"
check "attendance RPC: employee denied" "$(as_user "$EMP_A" "select count(*) from public.attendance_days(current_date - 3, current_date - 2)" | grep -o 'does not include activity analytics')" "does not include activity analytics"
check "system status: employee denied" "$(as_user "$EMP_A" "select public.system_status()" | grep -o 'Not allowed')" "Not allowed"

echo "== portal: own data only"
DAY=$(q "select (to_timestamp($H) at time zone 'Africa/Cairo')::date")
check "my_profile: name, department, time zone" "$(as_user "$EMP_A" "select public.my_profile()" | jq -c '[.name, .department, .timezone]')" '["K1 Alice","K1 Eng","Africa/Cairo"]'
check "my_profile: NULL when not linked" "$(as_user "$EMP_X" "select public.my_profile() is null")" t
MD=$(as_user "$EMP_A" "select public.my_day('$DAY')")
check "my_day: active and idle equal the K5 lanes (3840 / 900)" "$(echo "$MD" | jq -c '[.active, .idle]')" "[3840,900]"
LANE=$(as_user "$ADMIN" "select public.activity_lanes('$DAY', null, array['$ALICE']::uuid[])" | jq -c '.employees[0].segments')
check "my_day: segments identical to what the admin sees in Activity History" "$(echo "$MD" | jq -c '.segments')" "$LANE"
check "my_day: attendance figures equal the staff attendance view" \
  "$(echo "$MD" | jq -c '.attendance | [.active_seconds, .idle_seconds, .productive_seconds, .first_activity != null]')" \
  "$(as_user "$ADMIN" "select jsonb_build_array(active_seconds, idle_seconds, productive_seconds, first_activity is not null) from public.attendance_days('$DAY', ('$DAY'::date + 1), null, array['$ALICE']::uuid[])" | jq -c .)"
check "my_day: no titles or URLs in the payload" "$(echo "$MD" | grep -ci 'title\|url\|https\?:')" 0
check "my_day: not linked" "$(as_user "$EMP_X" "select public.my_day(current_date)" | grep -o 'not linked to an employee')" "not linked to an employee"
check "my_day: staff without a link are refused too" "$(as_user "$ADMIN" "select public.my_day(current_date)" | grep -o 'not linked to an employee')" "not linked to an employee"
check "my_day: day out of range" "$(as_user "$EMP_A" "select public.my_day(current_date - 500)" | grep -o 'within the last 400 days')" "within the last 400 days"
P=$(as_user "$EMP_A" "select public.my_period(current_date - 6, current_date + 1)")
check "my_period: one row per day; fixture day active 3840" "$(echo "$P" | jq -c "[(.days | length), ([.days[] | select(.day == \"$DAY\") | .active_seconds][0])]")" "[7,3840]"
check "my_period: more than 93 days rejected" "$(as_user "$EMP_A" "select public.my_period(current_date - 120, current_date)" | grep -o '1 to 93 days')" "1 to 93 days"
check "my_* functions callable by users take no employee parameter" "$(q "select count(*) from pg_proc where proname like 'my\_%' and pronamespace = 'public'::regnamespace and has_function_privilege('authenticated', oid, 'EXECUTE') and pg_get_function_identity_arguments(oid) ilike '%employee%'")" 0
q "update public.profiles set status = 'suspended' where user_id = '$EMP_A'" >/dev/null
check "suspended account: not linked" "$(as_user "$EMP_A" "select public.my_day(current_date)" | grep -o 'not linked to an employee')" "not linked to an employee"
q "update public.profiles set status = 'approved' where user_id = '$EMP_A'; update public.employees set status = 'archived' where id = '$ALICE'" >/dev/null
check "archived employee: not linked" "$(as_user "$EMP_A" "select public.my_profile() is null")" t
q "update public.employees set status = 'active' where id = '$ALICE'" >/dev/null
check "anonymous: portal functions not callable" "$(psql_admin -tA -c "set role anon" -c "select public.my_profile()" 2>&1 | grep -o 'permission denied' | head -1)" "permission denied"
check "internal cores not callable by users" "$(as_user "$EMP_A" "select public.activity_lanes_core('$CID', null, current_date, null, null, null, 0, 25)" | grep -o 'permission denied')|$(as_user "$EMP_A" "select * from public.my_gate()" | grep -o 'permission denied')" "permission denied|permission denied"

echo "== offline time requests"
OFF_START="date_trunc('hour', now()) - interval '1 day'"
REQ=$(as_user "$EMP_A" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$ALICE', $OFF_START, $OFF_START + interval '2 hours', 'meeting', 'Client visit') returning id")
check "request: employee records own offline time, pending, authored by them" "$(q "select status || ' ' || (created_by = '$EMP_A') from public.offline_activities where id = '$REQ'")" "pending true"
check "request: audited" "$(q "select count(*) from public.audit_events where target_type = 'offline_activities' and target_id = '$REQ'")" 1
check "request: not for a colleague" "$(as_user "$EMP_A" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$BOB', $OFF_START, $OFF_START + interval '1 hour', 'call', 'For Bob')" | grep -o 'row-level security')" "row-level security"
check "request: unlinked account cannot record" "$(as_user "$EMP_X" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$ALICE', $OFF_START - interval '5 hours', $OFF_START - interval '4 hours', 'call', 'Not mine')" | grep -o 'row-level security')" "row-level security"
check "request: overlap rejected" "$(as_user "$EMP_A" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$ALICE', $OFF_START + interval '1 hour', $OFF_START + interval '3 hours', 'call', 'Overlap')" | grep -o 'overlaps another offline activity')" "overlaps another offline activity"
check "request: future start rejected" "$(as_user "$EMP_A" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$ALICE', now() + interval '1 hour', now() + interval '2 hours', 'call', 'Later')" | grep -o 'cannot start in the future')" "cannot start in the future"
check "request: employee cannot approve" "$(as_user "$EMP_A" "select public.decide_offline_activity('$REQ', true)" | grep -o 'Not allowed')" "Not allowed"
check "request: employee cannot edit" "$(as_user "$EMP_A" "with x as (update public.offline_activities set status = 'approved' where id = '$REQ' returning 1) select count(*) from x")|$(q "select status from public.offline_activities where id = '$REQ'")" "0|pending"
check "request: employee sees own requests only" "$(as_user "$EMP_A" "select count(*) from public.offline_activities")|$(q "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note, created_by) values ('$CID', '$BOB', $OFF_START, $OFF_START + interval '1 hour', 'call', 'Bob call', '$ADMIN') returning 1")|$(as_user "$EMP_A" "select count(*) from public.offline_activities")" "1|1|1"
check "decision: manager of the department approves" "$(as_user "$MGR_ENG" "select public.decide_offline_activity('$REQ', true, 'ok')")|$(as_user "$EMP_A" "select status || ' ' || decision_note from public.offline_activities where id = '$REQ'")" "approved|approved ok"
check "approved entry: employee cannot delete" "$(as_user "$EMP_A" "with x as (delete from public.offline_activities where id = '$REQ' returning 1) select count(*) from x")|$(q "select count(*) from public.offline_activities where id = '$REQ'")" "0|1"
REQ2=$(as_user "$EMP_A" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$ALICE', $OFF_START - interval '6 hours', $OFF_START - interval '5 hours', 'training', 'Course') returning id")
check "pending entry: employee can withdraw it" "$(as_user "$EMP_A" "with x as (delete from public.offline_activities where id = '$REQ2' returning 1) select count(*) from x")" 1
check "approved offline time counts in my_period" "$(as_user "$EMP_A" "select public.my_period(current_date - 2, current_date + 1)" | jq '[.days[].offline_seconds] | add')" 7200
# A manager linked to their own employee record cannot decide on an entry about themselves.
q "update public.employees set user_id = '$MGR_ENG' where id = '$BOB'" >/dev/null
BOBREQ=$(q "select id from public.offline_activities where employee_id = '$BOB' and note = 'Bob call'")
check "decision: not on your own entry, even if someone else recorded it" "$(as_user "$MGR_ENG" "select public.decide_offline_activity('$BOBREQ', true)" | grep -o 'your own offline activity')" "your own offline activity"
check "linked staff account also gets the portal" "$(as_user "$MGR_ENG" "select public.my_profile() ->> 'name'")" "K1 Bob"
q "update public.employees set user_id = null where id = '$BOB'" >/dev/null
check "time off: employee reads own only" \
  "$(q "insert into public.employee_time_off (company_id, employee_id, start_date, end_date, kind) select '$CID', id, current_date + 10, current_date + 11, 'vacation' from public.employees where id in ('$ALICE', '$CAROL') returning 1" | wc -l)|$(as_user "$EMP_A" "select string_agg(employee_id::text, ',') from public.employee_time_off")" "2|$ALICE"

echo "== cross-company"
check "other company's admin cannot see Alice's requests" "$(as_user "$(uid k1-admin-b@spike.local)" "select count(*) from public.offline_activities where employee_id = '$ALICE'")" 0

q "delete from public.offline_activities where company_id = '$CID'; delete from public.employee_time_off where company_id = '$CID' and start_date >= current_date + 10;
   delete from public.alerts where message = 'k7'; delete from public.sessions where company_id = '$CID' and username = 'k1-alice'; delete from public.usb_events where company_id = '$CID' and ts = $H;
   update public.employees set user_id = null where id = '$ALICE'" >/dev/null
echo "K7 smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
