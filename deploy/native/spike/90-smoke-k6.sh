#!/usr/bin/env bash
# K6 checks (tasks/k6-operations.md): report schedules (validation, access), report periods, the
# queue job (idempotent, send hour, disabled), CSV content for the three report types (BOM, quoting,
# formula guard, department filter, truncation), delivery by notify-run with a CSV attachment to the
# local SMTP sink, retry/backoff, audit, and system_status / storage_estimate access and shape.
# Uses the K1 fixtures (runs 80-smoke-k1.sh first). Spike / test stack only.
. "$(dirname "$0")/env.sh"
T="$SPIKE_RUN/tmp"; OUT="$T/k6-recv"; mkdir -p "$T"; rm -rf "$OUT"
E="http://127.0.0.1:$EDGE_PORT"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
as_user() {
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" -c "$2" -c "commit" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^COMMIT$\|^ROLLBACK$' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /' || true
}

bash "$(dirname "$0")/80-smoke-k1.sh" > "$T/k1.log" 2>&1 || { echo "K1 fixtures failed:"; tail -5 "$T/k1.log"; exit 1; }
BIND="$RECV_BIND" OUT_DIR="$OUT" SMTP_SINK_PORT=2525 HOOK_PORT=2526 node "$(dirname "$0")/test-receivers.mjs" > "$T/k6-receivers.log" 2>&1 &
RECV=$!; trap 'kill $RECV 2>/dev/null' EXIT; sleep 1

CID=$(q "select id from public.companies where name='Spike Co'")
BID=$(q "select id from public.companies where name='K1 Other Co'")
q "update public.companies set timezone = 'Africa/Cairo', week_start = 1 where id = '$CID'" >/dev/null
q "delete from public.report_schedules where company_id = '$CID'" >/dev/null
# The storage estimate below expects default retention periods.
q "delete from public.retention_policies where company_id = '$CID'" >/dev/null
uid() { q "select id from auth.users where email='$1'"; }
ADMIN=$(uid k1-admin-a@spike.local); ADMIN_B=$(uid k1-admin-b@spike.local); MGR_ALL=$(uid k1-mgr-all@spike.local); AUDITOR=$(uid k1-auditor@spike.local)
emp() { q "select id from public.employees where company_id='$CID' and full_name='$1'"; }
ALICE=$(emp "K1 Alice")
ENG=$(q "select id from public.departments where company_id='$CID' and name='K1 Eng'")
SALES=$(q "select id from public.departments where company_id='$CID' and name='K1 Sales'")
BDEPT=$(q "select id from public.departments where company_id='$BID' and name='K1 B Dept'")
H=$(( $(date +%s) / 3600 * 3600 - 3 * 86400 ))
DAY=$(q "select (to_timestamp($H) at time zone 'Africa/Cairo')::date")
NEXT=$(q "select ('$DAY'::date + 1)")
echo "fixture day $DAY"

echo "== CSV cells"
check "csv: plain value" "$(q "select public.csv_cell('Alice')")" "Alice"
check "csv: comma and quotes are quoted" "$(q "select public.csv_cell('a,\"b\"')")" '"a,""b"""'
check "csv: formula start neutralised" "$(q "select public.csv_cell('=HYPERLINK(1)') || '|' || public.csv_cell('-2') || '|' || public.csv_cell('@x')")" "'=HYPERLINK(1)|'-2|'@x"
check "csv: null is empty; line ends with CRLF" "$(q "select encode(convert_to(public.csv_line(array['a', null, 'b']), 'UTF8'), 'hex')")" "612c2c620d0a"

echo "== schedules: validation and access"
S_DAY=$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, send_hour, recipients)
  values ('$CID', ' K6 Daily ', 'workforce', 'daily', 0, '{ Boss@Example.com ,boss@example.com, hr@example.com}') returning id")
check "schedule: created by admin; name trimmed; recipients normalised and de-duplicated" \
  "$(q "select name || '|' || array_to_string(recipients, ',') from public.report_schedules where id = '$S_DAY'")" "K6 Daily|boss@example.com,hr@example.com"
check "schedule: invalid address rejected" "$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, recipients) values ('$CID', 'K6 Bad', 'events', 'daily', '{nope}')" | grep -o 'Invalid email address')" "Invalid email address"
check "schedule: more than 20 recipients rejected" "$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, recipients) select '$CID', 'K6 Many', 'events', 'daily', array_agg('u' || g || '@example.com') from generate_series(1, 21) g" | grep -o 'report_schedules_recipients_check')" "report_schedules_recipients_check"
check "schedule: other company's department rejected" "$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, department_id, recipients) values ('$CID', 'K6 X', 'events', 'daily', '$BDEPT', '{a@example.com}')" | grep -o 'same company')" "same company"
check "schedule: bad type rejected" "$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, recipients) values ('$CID', 'K6 X', 'payroll', 'daily', '{a@example.com}')" | grep -o 'report_type_check')" "report_type_check"
check "schedule: manager cannot create" "$(as_user "$MGR_ALL" "insert into public.report_schedules (company_id, name, report_type, frequency, recipients) values ('$CID', 'K6 M', 'events', 'daily', '{a@example.com}')" | grep -o 'row-level security')" "row-level security"
check "schedule: manager and auditor see none" "$(as_user "$MGR_ALL" "select count(*) from public.report_schedules")|$(as_user "$AUDITOR" "select count(*) from public.report_schedules")" "0|0"
check "schedule: other company's admin sees none" "$(as_user "$ADMIN_B" "select count(*) from public.report_schedules where company_id = '$CID'")" 0
check "schedule: cannot move to another company" "$(as_user "$ADMIN" "update public.report_schedules set company_id = '$BID' where id = '$S_DAY'" | grep -o 'another company')" "another company"
check "schedule: create is audited" "$(q "select count(*) from public.audit_events where target_type = 'report_schedules' and target_id = '$S_DAY'")" 1

echo "== report periods"
check "period: daily = yesterday" "$(q "select period_from || ' ' || period_to || ' ' || period_key from public.report_period('daily', '2026-12-03', 1::smallint)")" "2026-12-02 2026-12-03 d:2026-12-02"
check "period: weekly (Monday start) = previous Mon-Sun" "$(q "select period_from || ' ' || period_to from public.report_period('weekly', '2026-12-03', 1::smallint)")" "2026-11-23 2026-11-30"
check "period: weekly on the first day of the week" "$(q "select period_from || ' ' || period_to from public.report_period('weekly', '2026-11-30', 1::smallint)")" "2026-11-23 2026-11-30"
check "period: weekly (Sunday start)" "$(q "select period_from || ' ' || period_to from public.report_period('weekly', '2026-12-06', 0::smallint)")" "2026-11-29 2026-12-06"
check "period: monthly = previous month (year boundary)" "$(q "select period_from || ' ' || period_to from public.report_period('monthly', '2027-01-15', 1::smallint)")" "2026-12-01 2027-01-01"

echo "== queue job"
LH=$(q "select extract(hour from now() at time zone 'Africa/Cairo')::int")
S_OFF=$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, send_hour, recipients, enabled) values ('$CID', 'K6 Off', 'events', 'daily', 0, '{a@example.com}', false) returning id")
q "select public.queue_due_reports()" >/dev/null
check "queue: due enabled schedule queued once for yesterday" "$(q "select count(*) || ' ' || min(period_key) from public.report_runs where schedule_id = '$S_DAY'")" "1 d:$(q "select (now() at time zone 'Africa/Cairo')::date - 1")"
check "queue: running again adds nothing (idempotent)" "$(q "select public.queue_due_reports() >= 0")|$(q "select count(*) from public.report_runs where schedule_id = '$S_DAY'")" "t|1"
check "queue: disabled schedule not queued" "$(q "select count(*) from public.report_runs where schedule_id = '$S_OFF'")" 0
if (( LH < 23 )); then
  S_LATER=$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, send_hour, recipients) values ('$CID', 'K6 Later', 'events', 'daily', $((LH + 1)), '{a@example.com}') returning id")
  q "select public.queue_due_reports()" >/dev/null
  check "queue: not queued before the local send hour" "$(q "select count(*) from public.report_runs where schedule_id = '$S_LATER'")" 0
  q "delete from public.report_schedules where id = '$S_LATER'" >/dev/null
fi
check "queue: job registered in pg_cron" "$(q "select schedule from cron.job where jobname = 'report-schedules'")" "*/15 * * * *"
check "queue: authenticated users cannot run it" "$(as_user "$ADMIN" "select public.queue_due_reports()" | grep -o 'permission denied')" "permission denied"
# The automatic run is not needed below; park it so it does not get delivered with the fixture runs.
q "update public.report_runs set status = 'failed', last_error = 'parked by smoke test' where schedule_id = '$S_DAY'" >/dev/null

echo "== report content"
fixture_run() { # schedule -> run id for the fixture day
  q "insert into public.report_runs (company_id, schedule_id, period_from, period_to, period_key, manual)
     values ('$CID', '$1', '$DAY', '$NEXT', 'fixture:' || gen_random_uuid(), true) returning id"
}
RUN_W=$(fixture_run "$S_DAY")
csv() { q "select content from public.report_csv($1${2:+, $2})" | tr -d '\r' | sed '/^$/d'; }
W=$(csv "$RUN_W")
check "workforce: starts with a UTF-8 BOM" "$(q "select left(content, 1) = chr(65279) from public.report_csv($RUN_W)")" t
check "workforce: header" "$(echo "$W" | head -1 | sed 's/^\xEF\xBB\xBF//')" "employee,department,active_hours,productive_hours,neutral_hours,unproductive_hours,undefined_hours,idle_hours,productive_share_pct"
check "workforce: Alice matches the rollups (3840 s active, 1200 productive, 600 neutral, 2040 undefined, 900 idle)" \
  "$(echo "$W" | grep '^K1 Alice,')" "K1 Alice,K1 Eng,1.07,0.33,0.17,0.00,0.57,0.25,31.3"
check "workforce: one row per employee with activity, sorted" "$(q "select row_count || ' ' || truncated from public.report_csv($RUN_W)")|$(echo "$W" | tail -n +2 | cut -d, -f1 | tr '\n' ';')" "5 false|K1 Alice;K1 Bob;K1 Carol;K1 Dana;k1-dave;"
check "workforce: truncated at the row limit" "$(q "select row_count || ' ' || truncated || ' ' || (length(content) - length(replace(content, chr(10), ''))) from public.report_csv($RUN_W, 1)")" "1 true 2"
S_SALES=$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, department_id, recipients) values ('$CID', 'K6 Sales', 'workforce', 'weekly', '$SALES', '{a@example.com}') returning id")
check "workforce: department filter (Sales only)" "$(csv "$(fixture_run "$S_SALES")" | tail -n +2 | cut -d, -f1 | tr '\n' ';')" "K1 Carol;k1-dave;"
S_ENG=$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, department_id, recipients) values ('$CID', 'K6 Eng att', 'attendance', 'weekly', '$ENG', '{a@example.com}') returning id")
A=$(csv "$(fixture_run "$S_ENG")")
check "attendance: header" "$(echo "$A" | head -1 | sed 's/^\xEF\xBB\xBF//' | cut -d, -f1-4,13-15)" "employee,department,workdays,present_days,at_work_hours,active_hours,offline_hours"
check "attendance: Eng subtree only (Alice, Bob), active hours from the rollups" "$(echo "$A" | tail -n +2 | cut -d, -f1,4,14 | tr '\n' ';')" "K1 Alice,1,1.07;K1 Bob,1,1.07;"
RULE=$(q "insert into public.event_rules (company_id, name, type, params, severity) values ('$CID', '=Late K6', 'late_start', '{\"min_minutes\": 10}', 'warning') returning id")
q "insert into public.activity_events (company_id, rule_id, employee_id, occurred_at, period_key, details)
   values ('$CID', '$RULE', '$ALICE', to_timestamp($H) + interval '5 minutes', 'k6-fixture', '{\"minutes\": 20}')" >/dev/null
S_EV=$(as_user "$ADMIN" "insert into public.report_schedules (company_id, name, report_type, frequency, recipients) values ('$CID', 'K6 Events', 'events', 'monthly', '{a@example.com}') returning id")
EVC=$(csv "$(fixture_run "$S_EV")")
check "events: header with the company time zone" "$(echo "$EVC" | head -1 | sed 's/^\xEF\xBB\xBF//')" "time (Africa/Cairo),employee,department,rule,type,severity,minutes,detail"
check "events: row in local time; rule name formula-guarded" "$(echo "$EVC" | tail -n +2)" "$(q "select to_char((to_timestamp($H) + interval '5 minutes') at time zone 'Africa/Cairo', 'YYYY-MM-DD HH24:MI')"),K1 Alice,K1 Eng,'=Late K6,late_start,warning,20,"
check "report_csv: not callable by users" "$(as_user "$ADMIN" "select row_count from public.report_csv($RUN_W)" | grep -o 'permission denied')" "permission denied"
check "report_csv: unknown run" "$(q "select public.report_csv(-1)" 2>&1 | grep -o 'Report run not found')" "Report run not found"
# Park the content-only runs.
q "update public.report_runs set status = 'failed', last_error = 'parked by smoke test' where period_key like 'fixture:%'" >/dev/null

echo "== send now and delivery (notify-run -> local SMTP sink)"
check "send now: manager denied" "$(as_user "$MGR_ALL" "select public.send_report_now('$S_EV')" | grep -o 'Not allowed')" "Not allowed"
check "send now: other company's schedule not found" "$(as_user "$ADMIN_B" "select public.send_report_now('$S_EV')" | grep -o 'Schedule not found')" "Schedule not found"
NOW_RUN=$(as_user "$ADMIN" "select public.send_report_now('$S_DAY')")
check "send now: queued for the latest complete period" "$(q "select status || ' ' || manual || ' ' || period_from from public.report_runs where id = $NOW_RUN")" "pending true $(q "select (now() at time zone 'Africa/Cairo')::date - 1")"
check "runs: admin can read, manager cannot" "$(as_user "$ADMIN" "select count(*) > 0 from public.report_runs")|$(as_user "$MGR_ALL" "select count(*) from public.report_runs")" "t|0"
check "runs: users cannot change runs" "$(as_user "$ADMIN" "update public.report_runs set status = 'sent' where id = $NOW_RUN" | grep -o 'permission denied')" "permission denied"
# Deliver a run for the fixture day so the attachment has rows (same path as a queued run).
q "update public.report_runs set period_from = '$DAY', period_to = '$NEXT' where id = $NOW_RUN" >/dev/null
EXPECT=$(q "select encode(convert_to(content, 'UTF8'), 'base64') from public.report_csv($NOW_RUN)" | tr -d '\n')
# The report-schedules cron job may have queued this test's schedules meanwhile; park those runs
# so only the run under test is sent.
q "update public.report_runs set status = 'failed', last_error = 'parked by K6 smoke' where status in ('pending', 'sending') and id <> $NOW_RUN" >/dev/null
run_notify() { curl -s -o "$T/k6-notify.json" -w '%{http_code}' -m 60 -X POST "$E/functions/v1/notify-run" -H "x-cron-secret: $CRON_SECRET"; }
code=$(run_notify)
check "notify-run: report sent (HTTP 200)" "$code|$(jq -c '.reports' "$T/k6-notify.json")" '200|{"claimed":1,"sent":1,"failed":0}'
MAIL=$(ls "$OUT"/mail-*.json 2>/dev/null | head -1)
check "email: one message to the schedule's recipients" "$(ls "$OUT"/mail-*.json 2>/dev/null | wc -l)|$(jq -r '.to | sort | join(",")' "$MAIL" 2>/dev/null)" "1|boss@example.com,hr@example.com"
check "email: subject names the report and the day" "$(jq -r .data "$MAIL" | tr -d '\r' | grep '^Subject:')" "Subject: [MoniSys] Workforce summary $DAY: K6 Daily"
GOT=$(jq -r .data "$MAIL" | tr -d '\r' | awk '/filename="/{f=1} f&&/^$/{b=1;next} b&&/^--=_monisys/{exit} b{printf "%s", $0}')
check "email: CSV attachment named for the period, identical to report_csv" \
  "$(jq -r .data "$MAIL" | tr -d '\r' | grep -o 'filename="[^"]*"')|$([[ "$GOT" == "$EXPECT" ]] && echo same)" "filename=\"workforce-$DAY-to-$DAY.csv\"|same"
check "run: sent with row count, audited" "$(q "select status || ' ' || row_count || ' ' || truncated || ' ' || attempts from public.report_runs where id = $NOW_RUN")|$(q "select count(*) from public.audit_events where action = 'report.delivered' and details ->> 'run_id' = '$NOW_RUN'")" "sent 5 false 1|1"
check "audit: no recipients or content in the audit entry" "$(q "select details ? 'recipients' and jsonb_typeof(details -> 'recipients') = 'number' and details::text not like '%example.com%' from public.audit_events where action = 'report.delivered' and details ->> 'run_id' = '$NOW_RUN'")" t
run_notify >/dev/null
check "a sent report is not sent again" "$(jq -c '.reports.claimed' "$T/k6-notify.json")|$(ls "$OUT"/mail-*.json | wc -l)" "0|1"

echo "== retry and backoff"
R2=$(as_user "$ADMIN" "select public.send_report_now('$S_EV')")
check "claim: returns the built report once" "$(q "select count(*) || ' ' || min(report_type) from public.claim_report_runs(5)")|$(q "select status from public.report_runs where id = $R2")" "1 events|sending"
check "claim: a run being sent is not claimed twice" "$(q "select count(*) from public.claim_report_runs(5)")" 0
q "select public.complete_report_run($R2, false, 'SMTP down')" >/dev/null
check "failure: back to pending with backoff and the error" "$(q "select status || ' ' || attempts || ' ' || (next_attempt_at > now()) || ' ' || last_error from public.report_runs where id = $R2")" "pending 1 true SMTP down"
q "update public.report_runs set attempts = 5, status = 'sending' where id = $R2" >/dev/null
q "select public.complete_report_run($R2, false, 'SMTP down')" >/dev/null
check "failure: gives up after 6 attempts" "$(q "select status || ' ' || attempts from public.report_runs where id = $R2")" "failed 6"
check "complete: ignored unless the run is being sent" "$(q "select public.complete_report_run($R2, true)")" f
check "claim/complete: not callable by users" "$(as_user "$ADMIN" "select count(*) from public.claim_report_runs(1)" | grep -o 'permission denied')" "permission denied"

echo "== system status and storage estimate"
ST=$(as_user "$ADMIN" "select public.system_status()")
check "status: agents, rollups, jobs, queues, license present" "$(echo "$ST" | jq -c '[(.agents.total >= 0), (.rollups.watermark != null), ([.jobs[].name] | index("report-schedules") != null), (.reports.failed_7d >= 1), (.notifications | has("pending")), (.license.valid != null)]')" "[true,true,true,true,true,true]"
check "status: job results from pg_cron" "$(echo "$ST" | jq -c '[.jobs[] | select(.name == "activity-rollup") | has("failures_24h")][0]')" true
check "status: database size hidden from company admins" "$(echo "$ST" | jq -c '.database')" null
check "status: manager and auditor denied" "$(as_user "$MGR_ALL" "select public.system_status()" | grep -o 'Not allowed')|$(as_user "$AUDITOR" "select public.system_status()" | grep -o 'Not allowed')" "Not allowed|Not allowed"
check "status: other company's agents are not counted" "$(as_user "$ADMIN_B" "select public.system_status()" | jq '.agents.total')" "$(q "select count(*) from public.devices where company_id = '$BID'")"
SE=$(as_user "$ADMIN" "select public.storage_estimate()")
check "estimate: all data types" "$(echo "$SE" | jq -c '[.items[].kind]')" '["events","activity_rollups","audit_events","sessions","alerts","screenshots"]'
check "estimate: events rows match this company; projection = per day x retention" \
  "$(echo "$SE" | jq -c '.items[] | select(.kind == "events") | [.rows, .retention_days, .projected_rows]')" \
  "[$(q "select count(*) || ',180,' || round(count(*) filter (where ts >= extract(epoch from now() - interval '7 days')) / 7.0 * 180) from public.events where company_id = '$CID'")]"
check "estimate: manager denied" "$(as_user "$MGR_ALL" "select public.storage_estimate()" | grep -o 'Not allowed')" "Not allowed"

q "delete from public.activity_events where period_key = 'k6-fixture'; delete from public.event_rules where id = '$RULE'" >/dev/null
echo "K6 smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
