#!/usr/bin/env bash
# Settings Phase 2 (tasks/settings-phase2.md): high-risk changes need a reason, which lands in the
# audit log; other changes do not; service changes are exempt; retention_change_preview counts what
# a shorter period deletes. Uses the K1 fixtures (runs 80-smoke-k1.sh first). Spike / test stack only.
. "$(dirname "$0")/env.sh"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
# as_user <user> <reason-or-empty> <sql>: one transaction as a console user, the reason sent like the console does.
as_user() {
  local hdr="{}"
  [[ -n "$2" ]] && hdr="{\"x-change-reason\":\"$(printf '%s' "$2" | base64 -w0)\"}"
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" \
    -c "select set_config('request.headers', '$hdr', true)" -c "$3" -c "commit" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^COMMIT$\|^ROLLBACK$\|^{' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /' || true
}
refused() { grep -o 'A reason is required to [A-Za-z ]*' | head -1; }
last_purpose() { q "select coalesce(purpose, '<none>') from public.audit_events where action = '$1' order by id desc limit 1"; }

bash "$(dirname "$0")/80-smoke-k1.sh" > "$T/k1.log" 2>&1 || { echo "K1 fixtures failed:"; tail -5 "$T/k1.log"; exit 1; }
CID=$(q "select id from public.companies where name='Spike Co'")
uid() { q "select id from auth.users where email='$1'"; }
ADMIN=$(uid k1-admin-a@spike.local); MGR=$(uid k1-mgr-all@spike.local); VIEWERU=$(uid k1-auditor@spike.local)
q "delete from public.retention_policies where company_id = '$CID'" >/dev/null

echo "== roles"
ENG=$(q "select id from public.departments where company_id = '$CID' and name = 'K1 Eng'")
check "role change without a reason is refused" "$(as_user "$ADMIN" "" "update public.user_roles set department_id = '$ENG' where user_id = '$MGR'" | refused)" "A reason is required to change a role"
as_user "$ADMIN" "Reorganised teams after merger لجنة" "update public.user_roles set department_id = '$ENG' where user_id = '$MGR'" >/dev/null
check "with a reason it saves; the reason (Arabic too) is in the audit log" "$(last_purpose user_roles.update)" "Reorganised teams after merger لجنة"
check "an update that changes nothing needs no reason" "$(as_user "$ADMIN" "" "with x as (update public.user_roles set role = role where user_id = '$MGR' returning 1) select count(*) from x")" 1
check "a reason under 5 characters is refused" "$(as_user "$ADMIN" "ok" "delete from public.user_roles where user_id = '$VIEWERU'" | refused)" "A reason is required to change a role"
check "a malformed header counts as no reason" "$(psql_admin -tA -c "begin" -c "set local role authenticated" -c "set local request.jwt.claims to '{\"sub\":\"$ADMIN\",\"role\":\"authenticated\"}'" -c "select set_config('request.headers', '{\"x-change-reason\":\"%%%not-base64\"}', true)" -c "delete from public.user_roles where user_id = '$VIEWERU'" -c "commit" 2>&1 | refused)" "A reason is required to change a role"
check "service changes (no console user) are exempt" "$(q "with x as (update public.user_roles set department_id = null where user_id = '$MGR' returning 1) select count(*) from x")" 1

echo "== retention"
check "longer period needs no reason" "$(as_user "$ADMIN" "" "insert into public.retention_policies (company_id, data_type, retention_days) values ('$CID', 'events', 400) returning retention_days")" 400
check "shorter period without a reason is refused" "$(as_user "$ADMIN" "" "update public.retention_policies set retention_days = 30 where company_id = '$CID' and data_type = 'events'" | refused)" "A reason is required to shorten a retention period"
check "upsert to a shorter period is refused too" "$(as_user "$ADMIN" "" "insert into public.retention_policies (company_id, data_type, retention_days) values ('$CID', 'events', 30) on conflict (company_id, data_type) do update set retention_days = excluded.retention_days" | refused)" "A reason is required to shorten a retention period"
check "deleting the override (back to the 180-day default) shortens it: refused" "$(as_user "$ADMIN" "" "delete from public.retention_policies where company_id = '$CID' and data_type = 'events'" | refused)" "A reason is required to shorten a retention period"
as_user "$ADMIN" "Legal asked for 90 days max" "update public.retention_policies set retention_days = 90 where company_id = '$CID' and data_type = 'events'" >/dev/null
check "with a reason it saves and is audited" "$(q "select retention_days from public.retention_policies where company_id = '$CID' and data_type = 'events'")|$(last_purpose retention_policies.update)" "90|Legal asked for 90 days max"
q "insert into public.events (device_id, username, company_id, type, ts, data) values ('k6-old', 'old', '$CID', 'heartbeat', extract(epoch from now() - interval '40 days')::bigint, '{}')" >/dev/null
check "preview counts records older than the new period" "$(as_user "$ADMIN" "" "select (public.retention_change_preview('events', 30) ->> 'rows')::int >= 1, public.retention_change_preview('events', 30) ->> 'shorter'")" "t|true"
check "preview of a longer period deletes nothing" "$(as_user "$ADMIN" "" "select public.retention_change_preview('events', 365) ->> 'rows', public.retention_change_preview('events', 365) ->> 'shorter'")" "0|false"
check "preview: managers refused, bad input rejected" "$(as_user "$MGR" "" "select public.retention_change_preview('events', 30)" | grep -o 'Not allowed')|$(as_user "$ADMIN" "" "select public.retention_change_preview('nope', 30)" | grep -o 'Unknown data type')" "Not allowed|Unknown data type"
q "delete from public.events where device_id = 'k6-old'" >/dev/null

echo "== privacy rules"
PR=$(as_user "$ADMIN" "" "insert into public.privacy_rules (company_id, field, match_type, pattern, action, enabled) values ('$CID', 'url', 'contains', '/payroll', 'redact', false) returning id")
check "adding a rule needs no reason" "$([[ -n "$PR" ]] && echo added)" "added"
check "turning a rule on needs no reason" "$(as_user "$ADMIN" "" "update public.privacy_rules set enabled = true where id = '$PR' returning enabled")" "t"
check "turning it off without a reason is refused" "$(as_user "$ADMIN" "" "update public.privacy_rules set enabled = false where id = '$PR'" | refused)" "A reason is required to weaken or remove a privacy rule"
check "changing its pattern without a reason is refused" "$(as_user "$ADMIN" "" "update public.privacy_rules set pattern = '/x' where id = '$PR'" | refused)" "A reason is required to weaken or remove a privacy rule"
check "deleting it with a reason works" "$(as_user "$ADMIN" "Rule replaced by a broader one" "with x as (delete from public.privacy_rules where id = '$PR' returning 1) select count(*) from x")|$(last_purpose privacy_rules.delete)" "1|Rule replaced by a broader one"

echo "== employees, departments, users, DLP"
EMP=$(q "insert into public.employees (company_id, full_name) values ('$CID', 'K9 Temp') returning id")
check "archiving needs no reason" "$(as_user "$ADMIN" "" "update public.employees set status = 'archived' where id = '$EMP' returning status")" "archived"
check "deleting an employee without a reason is refused" "$(as_user "$ADMIN" "" "delete from public.employees where id = '$EMP'" | refused)" "A reason is required to delete an employee"
check "with a reason it is deleted and audited" "$(as_user "$ADMIN" "Duplicate record" "with x as (delete from public.employees where id = '$EMP' returning 1) select count(*) from x")|$(last_purpose employees.delete)" "1|Duplicate record"
DEP=$(q "insert into public.departments (company_id, name) values ('$CID', 'K9 Temp dept') returning id")
check "renaming a department needs no reason" "$(as_user "$ADMIN" "" "update public.departments set name = 'K9 Temp 2' where id = '$DEP' returning name")" "K9 Temp 2"
check "deleting a department without a reason is refused" "$(as_user "$ADMIN" "" "delete from public.departments where id = '$DEP'" | refused)" "A reason is required to delete a department"
as_user "$ADMIN" "Team dissolved" "delete from public.departments where id = '$DEP'" >/dev/null
check "with a reason it is deleted" "$(q "select count(*) from public.departments where id = '$DEP'")" 0
PEND=$(q "insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at) values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', 'k9-user@spike.local', now(), now()) returning id")
q "update public.profiles set company_id = '$CID', status = 'pending' where user_id = '$PEND'" >/dev/null
check "approving a pending user needs no reason" "$(as_user "$ADMIN" "" "update public.profiles set status = 'approved' where user_id = '$PEND' returning status")" "approved"
check "suspending an approved user without a reason is refused" "$(as_user "$ADMIN" "" "update public.profiles set status = 'suspended' where user_id = '$PEND'" | refused)" "A reason is required to suspend or remove a user"
check "with a reason the user is suspended" "$(as_user "$ADMIN" "Left the company today" "update public.profiles set status = 'suspended' where user_id = '$PEND' returning status")" "suspended"
q "delete from public.profiles where user_id = '$PEND'; delete from auth.users where id = '$PEND'" >/dev/null
POL=$(q "insert into public.dlp_policies (company_id, name, enabled, conditions, action, status) values ('$CID', 'K9 watch example.com', true, '{\"event_types\":[\"web_activity\"],\"domains\":[\"example.com\"]}', 'notify', 'active') returning id" 2>/dev/null || true)
if [[ -n "$POL" ]]; then
  check "retiring a DLP policy without a reason is refused" "$(as_user "$ADMIN" "" "update public.dlp_policies set status = 'retired' where id = '$POL'" | refused)" "A reason is required to retire a DLP policy"
  check "with a reason it is retired" "$(as_user "$ADMIN" "Replaced by policy v2" "update public.dlp_policies set status = 'retired' where id = '$POL' returning status")" "retired"
  q "delete from public.dlp_policies where id = '$POL'" >/dev/null 2>&1 || true
else
  echo "SKIP  DLP retire (fixture policy could not be created with these columns)"
fi

echo "== reason on ordinary changes"
check "a reason sent with a non-guarded change is stored too" "$(as_user "$ADMIN" "Schedule tweak for Ramadan" "insert into public.work_schedules (company_id, name, workdays, start_time, end_time) values ('$CID', 'K9 Ramadan', '{1,2,3,4,5}', '10:00', '15:00') returning 1")|$(last_purpose work_schedules.insert)" "1|Schedule tweak for Ramadan"
q "delete from public.work_schedules where company_id = '$CID' and name = 'K9 Ramadan'" >/dev/null
check "control characters are removed, length capped at 500" "$(q "select set_config('monisys.change_reason', E'line one\\nline two', true) is not null, public.change_reason()")|$(q "select length(public.change_reason()) from (select set_config('monisys.change_reason', repeat('x', 700), true)) s")" "t|line one line two|500"

# Leave the company on default retention for the other suites.
q "delete from public.retention_policies where company_id = '$CID'" >/dev/null
echo "Safe changes smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
