#!/usr/bin/env bash
# K3 checks (tasks/k3-attendance.md): schedules, calendar, time off, offline activity and the
# attendance computation, with hand-calculated expectations across time zones, breaks, a night
# shift, inherited department schedules and tolerance edges. Uses its own company "K3 Test Co".
# Spike database only.
. "$(dirname "$0")/env.sh"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
as_user() {
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" -c "$2" -c "commit" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^COMMIT$\|^ROLLBACK$' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /' || true
}

echo "== fixtures"
q "delete from public.events where device_id like 'k3-dev-%'" >/dev/null   # left by a KEEP=1 run
q "delete from public.profiles where email like 'k3-%@spike.local'" >/dev/null
q "delete from auth.users where email like 'k3-%@spike.local'" >/dev/null
q "delete from public.companies where name in ('K3 Test Co', 'K3 Other Co')" >/dev/null
CID=$(q "insert into public.companies (name, timezone) values ('K3 Test Co', 'Africa/Cairo') returning id")
OID=$(q "insert into public.companies (name) values ('K3 Other Co') returning id")
for c in "$CID" "$OID"; do
  q "insert into public.licenses (company_id, status, trial_ends_at) values ('$c', 'trial', now() + interval '30 days')
     on conflict (company_id) do update set status = 'trial', trial_ends_at = excluded.trial_ends_at" >/dev/null
done
OPS=$(q "insert into public.departments (company_id, name) values ('$CID', 'Ops') returning id")
NIGHT=$(q "insert into public.departments (company_id, name, parent_id) values ('$CID', 'Ops Night', '$OPS') returning id")
mkuser() { # email, company, role, department-or-null
  local id; id=$(q "insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
                    values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', '$1', now(), now()) returning id")
  psql_admin >/dev/null <<SQL
insert into public.profiles (user_id, email, company_id, status) values ('$id', '$1', '$2', 'approved')
  on conflict (user_id) do update set company_id = excluded.company_id, status = 'approved';
delete from public.user_roles where user_id = '$id';
insert into public.user_roles (user_id, role, company_id, department_id) values ('$id', '$3', '$2', $4);
SQL
  echo "$id"
}
ADMIN1=$(mkuser k3-admin1@spike.local "$CID" admin null)
ADMIN2=$(mkuser k3-admin2@spike.local "$CID" admin null)
MGR_OPS=$(mkuser k3-mgr-ops@spike.local "$CID" manager "'$OPS'")
AUDITOR=$(mkuser k3-auditor@spike.local "$CID" auditor null)
OTHER=$(mkuser k3-other@spike.local "$OID" admin null)

emp() { # name, dept-or-null, tz-or-null, username
  local id; id=$(q "insert into public.employees (company_id, full_name, department_id, timezone) values ('$CID', '$1', $2, $3) returning id")
  q "insert into public.employee_identities (company_id, employee_id, kind, value) values ('$CID', '$id', 'username', '$4')" >/dev/null
  echo "$id"
}
A=$(emp "K3 Amira" null null k3-amira)
B=$(emp "K3 Basel" "'$NIGHT'" null k3-basel)
N=$(emp "K3 Nour" null null k3-nour)
T=$(emp "K3 Taro" null "'Asia/Tokyo'" k3-taro)
O=$(emp "K3 Omar" null null k3-omar)

# Monday at least 8 days ago (Cairo), so the whole week is in the past.
M=$(q "select date_trunc('week', (now() at time zone 'Africa/Cairo')::date - 8)::date")
d() { q "select ('$M'::date + $1)::text"; }
echo "week of $M"

echo "== schedules and calendar"
DAY=$(as_user "$ADMIN1" "insert into public.work_schedules (company_id, name, workdays, start_time, end_time, breaks, is_default)
  values ('$CID', 'Office day', '{1,2,3,4,5}', '09:00', '17:00', '[{\"start\":\"13:00\",\"end\":\"13:30\"}]', true) returning id")
OPSS=$(as_user "$ADMIN1" "insert into public.work_schedules (company_id, name, workdays, start_time, end_time, late_tolerance_min, early_tolerance_min)
  values ('$CID', 'Ops (Sun-Thu)', '{7,1,2,3,4}', '08:00', '16:00', 10, 10) returning id")
check "schedule: night shift rejected while the attendance day starts at midnight" \
  "$(as_user "$ADMIN1" "insert into public.work_schedules (company_id, name, start_time, end_time) values ('$CID', 'Night', '22:00', '06:00')" | grep -o 'crosses the attendance day start')" "crosses the attendance day start"
check "company: a day start inside the office shift is refused" "$(q "update public.companies set attendance_day_start = 12 where id = '$CID'" 2>&1 | grep -o 'would cross the new attendance day start')" "would cross the new attendance day start"
q "update public.companies set attendance_day_start = 7 where id = '$CID'" >/dev/null
NIGHTS=$(as_user "$ADMIN1" "insert into public.work_schedules (company_id, name, start_time, end_time) values ('$CID', 'Night', '22:00', '06:00') returning id")
check "schedule: night shift accepted with day start 07:00" "${#NIGHTS}" 36
check "schedule: break outside the shift rejected" "$(as_user "$ADMIN1" "insert into public.work_schedules (company_id, name, start_time, end_time, breaks) values ('$CID', 'Bad', '09:00', '17:00', '[{\"start\":\"18:00\",\"end\":\"18:30\"}]')" | grep -o 'outside the shift')" "outside the shift"
check "schedule: malformed breaks rejected" "$(as_user "$ADMIN1" "insert into public.work_schedules (company_id, name, start_time, end_time, breaks) values ('$CID', 'Bad2', '09:00', '17:00', '[{\"start\":\"9\",\"end\":\"10:00\"}]')" | grep -o 'Breaks must be a list')" "Breaks must be a list"
check "schedule: a second default rejected" "$(as_user "$ADMIN1" "insert into public.work_schedules (company_id, name, start_time, end_time, is_default) values ('$CID', 'Dup', '10:00', '18:00', true)" | grep -o 'duplicate key')" "duplicate key"
check "schedule: manager cannot create schedules" "$(as_user "$MGR_OPS" "insert into public.work_schedules (company_id, name, start_time, end_time) values ('$CID', 'Mgr', '10:00', '18:00')" | grep -o 'row-level security')" "row-level security"
as_user "$ADMIN1" "insert into public.work_schedule_assignments (company_id, schedule_id, target_type, target_id) values
  ('$CID', '$OPSS', 'department', '$OPS'), ('$CID', '$NIGHTS', 'employee', '$N')" >/dev/null
check "assignment: overlapping period for the same target rejected" "$(as_user "$ADMIN1" "insert into public.work_schedule_assignments (company_id, schedule_id, target_type, target_id, valid_from) values ('$CID', '$DAY', 'department', '$OPS', '$M')" | grep -o 'already has a schedule')" "already has a schedule"
check "assignment: other company's schedule rejected" "$(q "insert into public.work_schedule_assignments (company_id, schedule_id, target_type, target_id) values ('$OID', '$DAY', 'employee', '$A')" 2>&1 | grep -o 'same company')" "same company"
as_user "$ADMIN1" "insert into public.work_calendar_days (company_id, day, kind, name, end_time) values
  ('$CID', '$(d 1)', 'holiday', 'Test holiday', null), ('$CID', '$(d 2)', 'short_day', 'Short day', '14:00')" >/dev/null
check "time off: manager cannot add for someone outside the department" "$(as_user "$MGR_OPS" "insert into public.employee_time_off (company_id, employee_id, start_date, end_date, kind) values ('$CID', '$A', '$(d 3)', '$(d 3)', 'vacation')" | grep -o 'row-level security')" "row-level security"
as_user "$MGR_OPS" "insert into public.employee_time_off (company_id, employee_id, start_date, end_date, kind) values ('$CID', '$B', '$(d 2)', '$(d 2)', 'sick')" >/dev/null
check "time off: manager adds for own department (sub-department member)" "$(q "select count(*) from public.employee_time_off where employee_id = '$B'")" 1

echo "== activity (app at start, heartbeat every minute, lock at the end)"
psql_admin >/dev/null <<SQL
create temporary table k3_sess (usr text, tz text, s timestamp, e timestamp);
insert into k3_sess values
  ('k3-amira', 'Africa/Cairo', '$M 09:10', '$M 17:05'),          -- Mon: on time (tolerance 15)
  ('k3-amira', 'Africa/Cairo', '$(d 2) 09:00', '$(d 2) 13:50'),  -- Wed short day to 14:00: not early (13:45 limit)
  ('k3-amira', 'Africa/Cairo', '$(d 3) 09:20', '$(d 3) 16:30'),  -- Thu: late 20 min, early 30 min
  ('k3-basel', 'Africa/Cairo', '$M 08:12', '$M 16:00'),          -- Mon (Ops 08:00, tolerance 10): late 12 min
  ('k3-nour',  'Africa/Cairo', '$M 22:05', '$(d 1) 05:40'),      -- Mon night shift 22:00-06:00: on time, early 20 min
  ('k3-taro',  'Asia/Tokyo',   '$M 09:30', '$M 17:00'),          -- Mon in Tokyo: late 30 min
  ('k3-omar',  'Africa/Cairo', '$M 10:00', '$M 17:00');          -- Mon: late by the computer, covered by offline time
insert into public.events (device_id, username, company_id, type, ts, data)
select 'k3-dev-' || usr, usr, '$CID'::uuid, 'app_usage', extract(epoch from s at time zone tz)::bigint, '{"app_name":"Microsoft Excel"}'::jsonb from k3_sess
union all
select 'k3-dev-' || usr, usr, '$CID'::uuid, 'heartbeat', extract(epoch from g at time zone tz)::bigint, '{}'::jsonb
from k3_sess, generate_series(s + interval '1 minute', e - interval '1 minute', interval '1 minute') g
union all
select 'k3-dev-' || usr, usr, '$CID'::uuid, 'lock', extract(epoch from e at time zone tz)::bigint, '{"action":"locked"}'::jsonb from k3_sess;
select public.rollup_activity_backfill('$CID', ('$M'::date - 2)::timestamp at time zone 'UTC', ('$M'::date + 9)::timestamp at time zone 'UTC');
SQL
OLDH=$(q "select extract(epoch from date_trunc('hour', now() - interval '50 days'))::bigint")
ITEM=$(q "select id from public.activity_items where company_id = '$CID' limit 1")
q "insert into public.activity_hourly (company_id, hour, device_id, username, item_id, active_seconds) values ('$CID', to_timestamp($OLDH), 'k3-dev-old', 'k3-amira', $ITEM, 1200)" >/dev/null
psql_admin -q -f "$REPO_ROOT/supabase/migrations/20261201100400_k3_attendance.sql" >/dev/null 2>&1 || true   # idempotent re-run: fills whole-hour bounds
check "bounds: hours older than the rebuild get whole-hour bounds" "$(q "select (first_active = to_timestamp($OLDH))::text || (last_active = to_timestamp($OLDH + 3600))::text from public.activity_bounds where device_id = 'k3-dev-old'")" "truetrue"
check "bounds: first and last active second stored per hour" "$(q "select to_char(min(first_active) at time zone 'Africa/Cairo', 'HH24:MI')||'-'||to_char(max(last_active) at time zone 'Africa/Cairo', 'HH24:MI') from public.activity_bounds where device_id = 'k3-dev-k3-amira' and first_active < '$M'::date + 1")" "09:10-17:05"

echo "== offline activity (two-person rule)"
OFF=$(as_user "$ADMIN1" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note)
  values ('$CID', '$O', ('$M 08:50'::timestamp at time zone 'Africa/Cairo'), ('$M 10:00'::timestamp at time zone 'Africa/Cairo'), 'meeting', 'Client visit') returning id")
check "offline: overlapping entry rejected" "$(as_user "$ADMIN2" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$O', ('$M 09:30'::timestamp at time zone 'Africa/Cairo'), ('$M 11:00'::timestamp at time zone 'Africa/Cairo'), 'call', 'Overlap')" | grep -o 'overlaps')" "overlaps"
check "offline: future start rejected" "$(as_user "$ADMIN2" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$O', now() + interval '1 hour', now() + interval '2 hours', 'call', 'Future')" | grep -o 'future')" "future"
check "offline: more than 16 hours rejected" "$(as_user "$ADMIN2" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note) values ('$CID', '$O', now() - interval '40 hours', now() - interval '20 hours', 'call', 'Long')" | grep -o 'check constraint')" "check constraint"
check "offline: direct status change rejected" "$(as_user "$ADMIN2" "update public.offline_activities set status = 'approved' where id = '$OFF' returning id")" ""
check "offline: author cannot approve own entry" "$(as_user "$ADMIN1" "select public.decide_offline_activity('$OFF', true)" | grep -o 'Another admin or manager')" "Another admin or manager"
check "offline: department manager cannot decide for someone outside the department" "$(as_user "$MGR_OPS" "select public.decide_offline_activity('$OFF', true)" | grep -o 'Not allowed')" "Not allowed"
check "offline: second admin approves" "$(as_user "$ADMIN2" "select public.decide_offline_activity('$OFF', true, 'Confirmed with client')")" "approved"
check "offline: second decision refused" "$(as_user "$ADMIN2" "select public.decide_offline_activity('$OFF', false)" | grep -o 'Already approved')" "Already approved"
as_user "$ADMIN1" "insert into public.offline_activities (company_id, employee_id, start_at, end_at, kind, note)
  values ('$CID', '$O', ('$(d 4) 09:00'::timestamp at time zone 'Africa/Cairo'), ('$(d 4) 12:00'::timestamp at time zone 'Africa/Cairo'), 'field_work', 'Pending only')" >/dev/null
check "offline: approval audited" "$(q "select count(*) from public.audit_events where action = 'offline_activities.update' and target_id = '$OFF'")" 1

echo "== attendance (expected values computed by hand)"
ROW="select day_type||'|'||coalesce(scheduled_seconds::text,'-')||'|'||coalesce(to_char(first_activity at time zone timezone,'HH24:MI'),'-')||'|'||coalesce(to_char(last_activity at time zone timezone,'HH24:MI'),'-')||'|'||coalesce(late_seconds::text,'-')||'|'||coalesce(early_seconds::text,'-')||'|'||absent from public.attendance_days('$M', ('$M'::date + 7))"
r() { as_user "$ADMIN1" "$ROW where employee_name = '$1' and day = '$2'"; }
check "Amira Mon: within late tolerance, 8h - 30 min break" "$(r 'K3 Amira' "$M")" "workday|27000|09:10|17:05|-|-|false"
check "Amira Tue: company holiday, not absent" "$(r 'K3 Amira' "$(d 1)")" "holiday|27000|-|-|-|-|false"
check "Amira Wed: short day to 14:00 with break (4h30), 13:50 not early" "$(r 'K3 Amira' "$(d 2)")" "workday|16200|09:00|13:50|-|-|false"
check "Amira Thu: late 20 min and early 30 min" "$(r 'K3 Amira' "$(d 3)")" "workday|27000|09:20|16:30|1200|1800|false"
check "Amira Fri: no activity on a workday = absent" "$(r 'K3 Amira' "$(d 4)")" "workday|27000|-|-|-|-|true"
check "Amira Sat: weekend" "$(r 'K3 Amira' "$(d 5)")" "weekend|27000|-|-|-|-|false"
check "Basel Mon: inherits Ops from parent department, late 12 min (tolerance 10)" "$(r 'K3 Basel' "$M")" "workday|28800|08:12|16:00|720|-|false"
check "Basel Wed: sick (time off) on the short day (08:00-14:00), not absent" "$(r 'K3 Basel' "$(d 2)")" "time_off|21600|-|-|-|-|false"
check "Basel Fri: Ops weekend" "$(r 'K3 Basel' "$(d 4)")" "weekend|28800|-|-|-|-|false"
check "Basel Sun: Ops workday with no activity = absent" "$(r 'K3 Basel' "$(d 6)")" "workday|28800|-|-|-|-|true"
check "Nour Mon: night shift 22:00-06:00 as one attendance day, early 20 min" "$(r 'K3 Nour' "$M")" "workday|28800|22:05|05:40|-|1200|false"
check "Nour Tue: holiday (calendar applies to the night schedule too)" "$(as_user "$ADMIN1" "$ROW where employee_name = 'K3 Nour' and day = '$(d 1)'" | cut -d'|' -f1)" "holiday"
check "Taro Mon: Tokyo time zone, late 30 min" "$(r 'K3 Taro' "$M")" "workday|27000|09:30|17:00|1800|-|false"
check "Taro: times reported in his zone" "$(as_user "$ADMIN1" "select distinct timezone from public.attendance_days('$M', ('$M'::date + 1)) where employee_name = 'K3 Taro'")" "Asia/Tokyo"
check "Omar Mon: approved offline meeting covers the start (not late)" "$(r 'K3 Omar' "$M")" "workday|27000|10:00|17:00|-|-|false"
check "Omar Mon: offline time counted (70 min)" "$(as_user "$ADMIN1" "select offline_seconds||'|'||at_work_seconds from public.attendance_days('$M', ('$M'::date + 1)) where employee_name = 'K3 Omar'")" "4200|29400"
check "Omar Fri: pending offline time does not count = absent" "$(r 'K3 Omar' "$(d 4)" | cut -d'|' -f7)" "true"
check "active time: Amira Mon 7h55 (locked at 17:05)" "$(as_user "$ADMIN1" "select active_seconds from public.attendance_days('$M', ('$M'::date + 1)) where employee_name = 'K3 Amira'")" 28500
check "counts: late/early/absent for the week" "$(as_user "$ADMIN1" "select public.attendance_counts('$M', ('$M'::date + 7)) -> 'current'" | jq -c '[.late, .early, .absent]')" "[3,2,12]"

echo "== scope and validation"
check "scope: Ops manager sees only Ops (incl. sub-department)" "$(as_user "$MGR_OPS" "select string_agg(distinct employee_name, ',') from public.attendance_days('$M', ('$M'::date + 7))")" "K3 Basel"
check "scope: Ops manager sees only Ops offline activity" "$(as_user "$MGR_OPS" "select count(*) from public.offline_activities")" 0
check "scope: auditor denied" "$(as_user "$AUDITOR" "select count(*) from public.attendance_days('$M', ('$M'::date + 7))" | grep -o 'does not include activity analytics')" "does not include activity analytics"
check "tenant: other company sees none of ours" "$(as_user "$OTHER" "select count(*) from public.attendance_days('$M', ('$M'::date + 7)) where employee_name like 'K3 %'")|$(as_user "$OTHER" "select count(*) from public.work_schedules where company_id = '$CID'")" "0|0"
check "validation: more than 93 days" "$(as_user "$ADMIN1" "select count(*) from public.attendance_days('$M', ('$M'::date + 94))" | grep -o 'must not exceed 93 days')" "must not exceed 93 days"
check "validation: reversed range" "$(as_user "$ADMIN1" "select count(*) from public.attendance_days('$M', '$M')" | grep -o 'valid date range')" "valid date range"
check "anon has no access to schedules" "$(psql_admin -tA -c "set role anon" -c "select count(*) from public.work_schedules" 2>&1 | grep -o 'permission denied')" "permission denied"
check "audit: schedule and calendar changes recorded" "$(q "select count(distinct action) from public.audit_events where company_id = '$CID' and action in ('work_schedules.insert','work_schedule_assignments.insert','work_calendar_days.insert','employee_time_off.insert','offline_activities.insert')")" 5

if [[ "${KEEP:-0}" != 1 ]]; then
  q "delete from public.events where device_id like 'k3-dev-%'" >/dev/null
  q "delete from public.activity_hourly where device_id = 'k3-dev-old'" >/dev/null
  q "delete from public.profiles where email like 'k3-%@spike.local'" >/dev/null
  q "delete from auth.users where email like 'k3-%@spike.local'" >/dev/null
  q "delete from public.companies where id in ('$CID', '$OID')" >/dev/null
fi
echo "K3 smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
