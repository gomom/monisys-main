#!/usr/bin/env bash
# K2 load test: 200 employees in 10 departments, 62 days x 10 working hours x 5 apps/sites per hour
# (620,000 rollup rows: a 31-day range plus its comparison period). Times dashboard_summary,
# employee_activity_totals and live_status as an admin and as a department manager.
# Target (roadmap exit criterion): dashboard_summary under 500 ms for 31 days.
# Uses its own company "K2 Load Co", removed at the end unless KEEP=1. Spike database only.
. "$(dirname "$0")/env.sh"
q() { psql_admin -tA -c "$1"; }
RUNS=${RUNS:-5}
# typical: 15 different apps/sites per person per day (judged against the target)
# heavy:   30 different apps/sites per person per day (reported)
PROFILE=${PROFILE:-typical}
[[ "$PROFILE" == typical || "$PROFILE" == heavy ]] || { echo "PROFILE must be typical or heavy" >&2; exit 2; }
echo "profile: $PROFILE"

q "delete from public.profiles where email like 'k2-load-%@spike.local'" >/dev/null
q "delete from auth.users where email like 'k2-load-%@spike.local'" >/dev/null
q "delete from public.companies where name = 'K2 Load Co'" >/dev/null
CID=$(q "insert into public.companies (name, timezone) values ('K2 Load Co', 'Africa/Cairo') returning id")
q "insert into public.licenses (company_id, status, trial_ends_at) values ('$CID', 'trial', now() + interval '30 days')
   on conflict (company_id) do update set status = 'trial', trial_ends_at = excluded.trial_ends_at" >/dev/null
mkuser() { # email, role, department-or-null
  local id; id=$(q "insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
                    values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', '$1', now(), now()) returning id")
  psql_admin >/dev/null <<SQL
insert into public.profiles (user_id, email, company_id, status) values ('$id', '$1', '$CID', 'approved')
  on conflict (user_id) do update set company_id = excluded.company_id, status = 'approved';
delete from public.user_roles where user_id = '$id';
insert into public.user_roles (user_id, role, company_id, department_id) values ('$id', '$2', '$CID', $3);
SQL
  echo "$id"
}

echo "== generating data"
start=$(date +%s)
psql_admin >/dev/null <<SQL
insert into public.departments (company_id, name) select '$CID', 'Load Dept ' || g from generate_series(0, 9) g;
insert into public.employees (company_id, full_name, department_id)
select '$CID', 'Load Employee ' || e, (select id from public.departments where company_id = '$CID' and name = 'Load Dept ' || (e % 10))
from generate_series(0, 199) e;
insert into public.employee_identities (company_id, employee_id, kind, value)
select '$CID', id, 'username', 'load-user-' || split_part(full_name, ' ', 3) from public.employees where company_id = '$CID';
insert into public.activity_items (company_id, app, domain, category)
select '$CID', v.app, v.dom, public.item_category('$CID', nullif(v.app, ''), nullif(v.dom, ''))
from (values ('microsoft excel',''),('microsoft word',''),('microsoft outlook',''),('microsoft teams',''),('slack',''),
             ('visual studio code',''),('powershell',''),('figma',''),('zoom',''),('notepad',''),
             ('google chrome','github.com'),('google chrome','youtube.com'),('google chrome','chatgpt.com'),('google chrome','linkedin.com'),
             ('google chrome','facebook.com'),('google chrome','amazon.com'),('google chrome','docs.google.com'),('google chrome','atlassian.net'),
             ('google chrome','salesforce.com'),('google chrome','dropbox.com'),('microsoft edge','mail.google.com'),('microsoft edge','x.com'),
             ('microsoft edge','kooora.com'),('microsoft edge','netflix.com'),('microsoft edge','stackoverflow.com'),('microsoft edge','canva.com'),
             ('microsoft edge','claude.ai'),('microsoft edge','notion.so'),('microsoft edge','reddit.com'),('microsoft edge','example.org')) v(app, dom);
create temporary table k2_items as select row_number() over (order by id) - 1 as n, id from public.activity_items where company_id = '$CID';
insert into public.activity_hourly (company_id, hour, device_id, username, item_id, active_seconds, idle_seconds)
select '$CID',
       to_timestamp(((extract(epoch from now())::bigint / 86400) - 62 + d) * 86400 + hr * 3600),
       'load-dev-' || e, 'load-user-' || e, i.id,
       500 + (e * 7 + hr * 13 + k * 17) % 200, (e + hr + k) % 120
from generate_series(0, 199) e cross join generate_series(0, 61) d cross join generate_series(6, 15) hr
cross join generate_series(0, 4) k
join k2_items i on i.n = CASE WHEN '$PROFILE' = 'heavy'
                              THEN (e + d + hr + k * 6) % 30                                   -- 30 distinct per person-day
                              ELSE (e % 2) * 15 + (d + hr % 3 + k * 3) % 15 END;               -- 15 distinct per person-day
-- K3: first/last activity per hour and a default schedule, so attendance has real work to do.
insert into public.activity_bounds (company_id, hour, device_id, username, first_active, last_active)
select company_id, hour, device_id, username, hour + interval '2 minutes', hour + interval '58 minutes'
from public.activity_hourly where company_id = '$CID' group by 1, 2, 3, 4;
insert into public.work_schedules (company_id, name, workdays, start_time, end_time, breaks, is_default)
values ('$CID', 'Load day', '{7,1,2,3,4}', '08:00', '16:00', '[{"start":"12:00","end":"12:30"}]', true);
-- Rows were written directly (not by the rollup job), so build the daily model the same way a time zone change does.
select public.rebuild_activity_daily('$CID');
analyze public.activity_hourly; analyze public.activity_daily; analyze public.activity_subjects; analyze public.activity_bounds; analyze public.work_schedules; analyze public.activity_items; analyze public.employees; analyze public.employee_identities;
SQL
echo "rows: $(q "select count(*) from public.activity_hourly where company_id = '$CID'") hourly, $(q "select count(*) from public.activity_daily where company_id = '$CID'") daily, in $(( $(date +%s) - start ))s"
ADMIN=$(mkuser k2-load-admin@spike.local admin null)
MGR=$(mkuser k2-load-mgr@spike.local manager "(select id from public.departments where company_id = '$CID' and name = 'Load Dept 3')")

timeit() { # user, label, sql -> median ms of $RUNS runs (first run warms the cache and is discarded)
  local times=()
  for i in $(seq 0 "$RUNS"); do
    local t
    t=$(psql_admin -tA -c "begin" -c "set local role authenticated" \
         -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" \
         -c "\\timing on" -c "$3" -c "rollback" 2>&1 | sed -n 's/^Time: \([0-9.]*\) ms.*/\1/p' | head -1)  # first timed statement = the query
    [[ $i -gt 0 ]] && times+=("$t")
  done
  local med; med=$(printf '%s\n' "${times[@]}" | sort -n | awk '{a[NR]=$1} END {print a[int((NR+1)/2)]}')
  printf '%-58s median %8.1f ms  (runs: %s)\n' "$2" "$med" "${times[*]}" >&2
  echo "$med"
}
# Whole days in the company time zone, as the console sends them (yesterday back 31 days).
TO="(date_trunc('day', now() at time zone 'Africa/Cairo') at time zone 'Africa/Cairo')"; FROM="($TO - interval '31 days')"
echo "== timings ($RUNS runs each, after one warm-up)"
d31=$(timeit "$ADMIN" "dashboard_summary 31 days, admin (200 employees)" "select length(public.dashboard_summary($FROM, $TO)::text)" )
timeit "$ADMIN" "dashboard_summary 1 day, admin" "select length(public.dashboard_summary($TO - interval '1 day', $TO)::text)" >/dev/null
timeit "$MGR" "dashboard_summary 31 days, department manager (20)" "select length(public.dashboard_summary($FROM, $TO)::text)" >/dev/null
timeit "$ADMIN" "employee_activity_totals 31 days, admin" "select count(*) from public.employee_activity_totals($FROM, $TO)" >/dev/null
timeit "$ADMIN" "dashboard_summary 31 days, not day-aligned (hourly path)" "select length(public.dashboard_summary(now() - interval '31 days', now())::text)" >/dev/null
DFROM="((now() at time zone 'Africa/Cairo')::date - 31)"; DTO="((now() at time zone 'Africa/Cairo')::date)"
timeit "$ADMIN" "attendance_days 31 days, admin (200 employees)" "select count(*) from public.attendance_days($DFROM, $DTO)" >/dev/null
timeit "$MGR" "attendance_days 31 days, department manager (20)" "select count(*) from public.attendance_days($DFROM, $DTO)" >/dev/null
timeit "$ADMIN" "attendance_counts 31 days + previous 31, admin" "select public.attendance_counts($DFROM, $DTO)" >/dev/null
timeit "$ADMIN" "productivity_heatmap 31 days, admin" "select length(public.productivity_heatmap($DFROM, $DTO)::text)" >/dev/null
timeit "$ADMIN" "apps_websites 31 days (all items), admin" "select length(public.apps_websites($DFROM, $DTO)::text)" >/dev/null
timeit "$ADMIN" "productivity_compare 31 days, 8 employees" "select length(public.productivity_compare($DFROM, $DTO, 'employee', (select array_agg(id) from (select id from public.employees where company_id = '$CID' limit 8) x))::text)" >/dev/null
timeit "$ADMIN" "live_status, admin" "select count(*) from public.live_status()" >/dev/null
echo "sanity: $(psql_admin -tA -c "begin" -c "set local role authenticated" -c "set local request.jwt.claims to '{\"sub\":\"$ADMIN\"}'" \
  -c "select (public.dashboard_summary($FROM, $TO) -> 'kpis' -> 'current' ->> 'people') || ' people, ' || jsonb_array_length(public.dashboard_summary($FROM, $TO) -> 'timeline') || ' daily buckets'" -c rollback | grep people)"

if [[ "${KEEP:-0}" != 1 ]]; then
  q "delete from public.profiles where email like 'k2-load-%@spike.local'" >/dev/null
  q "delete from auth.users where email like 'k2-load-%@spike.local'" >/dev/null
  q "delete from public.companies where id = '$CID'" >/dev/null
  echo "load data removed"
fi
awk -v m="$d31" 'BEGIN { if (m + 0 < 500) { print "RESULT: PASS (31-day dashboard " m " ms < 500 ms)"; exit 0 } else { print "RESULT: FAIL (31-day dashboard " m " ms >= 500 ms)"; exit 1 } }'
