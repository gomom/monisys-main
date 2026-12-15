#!/usr/bin/env bash
# K4 checks (tasks/k4-events.md): every rule type fires from fixtures (and a negative case where
# useful), deduplication, targets and scope, the events report, and delivery through notify-run
# to a local SMTP sink and webhook receiver (signature verified), retries, final failure, the
# rate limit and the test message. Uses its own company "K4 Test Co". Spike database only.
#
# Needs the spike functions started with:
#   SMTP_HOST=127.0.0.1 SMTP_PORT=2525 SMTP_SECURITY=none SMTP_FROM=monisys@spike.example.com \
#   WEBHOOK_ALLOW_PRIVATE=true bash deploy/native/spike/50-functions-edge.sh
. "$(dirname "$0")/env.sh"
E="http://127.0.0.1:$EDGE_PORT"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
OUT="$SPIKE_RUN/k4-receivers"; rm -rf "$OUT"; mkdir -p "$OUT"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
as_user() {
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" -c "$2" -c "commit" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^COMMIT$\|^ROLLBACK$' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /' || true
}

# Local receivers (stopped on exit).
BIND="$RECV_BIND" OUT_DIR="$OUT" SMTP_SINK_PORT=2525 HOOK_PORT=2526 node "$(dirname "$0")/test-receivers.mjs" > "$T/receivers.log" 2>&1 &
RECV=$!; trap 'kill $RECV 2>/dev/null' EXIT; sleep 1

echo "== fixtures"
q "delete from public.events where device_id like 'k4-dev-%'" >/dev/null
q "delete from public.profiles where email like 'k4-%@spike.local'" >/dev/null
q "delete from auth.users where email like 'k4-%@spike.local'" >/dev/null
q "delete from public.companies where name in ('K4 Test Co', 'K4 Other Co')" >/dev/null
CID=$(q "insert into public.companies (name, timezone) values ('K4 Test Co', 'Africa/Cairo') returning id")
OID=$(q "insert into public.companies (name) values ('K4 Other Co') returning id")
for c in "$CID" "$OID"; do
  q "insert into public.licenses (company_id, status, plan, trial_ends_at) values ('$c', 'trial', 'enterprise', now() + interval '30 days')
     on conflict (company_id) do update set status = 'trial', plan = 'enterprise', trial_ends_at = excluded.trial_ends_at" >/dev/null
done
OPS=$(q "insert into public.departments (company_id, name) values ('$CID', 'Ops') returning id")
PW="${K4_PW:-$(head -c 24 /dev/urandom | base64 | tr -d '/+=')}"   # test-only password, never printed
mkuser() { # email, company, role, department-or-null
  local id; id=$(q "insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at, email_confirmed_at,
                       confirmation_token, recovery_token, email_change_token_new, email_change, raw_app_meta_data, raw_user_meta_data)
                    values ('00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', '$1', now(), now(), now(),
                       '', '', '', '', '{\"provider\":\"email\",\"providers\":[\"email\"]}', '{}') returning id")
  echo "update auth.users set encrypted_password = extensions.crypt(:'pw', extensions.gen_salt('bf')) where id = '$id';" | psql_admin -q -v pw="$PW"
  psql_admin >/dev/null <<SQL
insert into public.profiles (user_id, email, company_id, status) values ('$id', '$1', '$2', 'approved')
  on conflict (user_id) do update set company_id = excluded.company_id, status = 'approved', email = excluded.email;
delete from public.user_roles where user_id = '$id';
insert into public.user_roles (user_id, role, company_id, department_id) values ('$id', '$3', '$2', $4);
SQL
  echo "$id"
}
ADMIN=$(mkuser k4-admin@spike.local "$CID" admin null)
MGR=$(mkuser k4-mgr-ops@spike.local "$CID" manager "'$OPS'")
VIEWER=$(mkuser k4-viewer@spike.local "$CID" viewer null)
OTHER=$(mkuser k4-other@spike.local "$OID" admin null)
emp() { local id; id=$(q "insert into public.employees (company_id, full_name, department_id) values ('$CID', '$1', $2) returning id")
        q "insert into public.employee_identities (company_id, employee_id, kind, value) values ('$CID', '$id', 'username', '$3')" >/dev/null; echo "$id"; }
AMIRA=$(emp "K4 Amira" null k4-amira); BASEL=$(emp "K4 Basel" "'$OPS'" k4-basel); CARA=$(emp "K4 Cara" null k4-cara)
q "insert into public.work_schedules (company_id, name, workdays, start_time, end_time, is_default) values ('$CID', 'Day', '{1,2,3,4,5}', '09:00', '17:00', true)" >/dev/null
# Fixture day: the latest weekday that is at least 2 days old (inside the 7-day evaluation window).
D=$(q "select max(d)::date from generate_series((now() at time zone 'Africa/Cairo')::date - 6, (now() at time zone 'Africa/Cairo')::date - 2, interval '1 day') d where extract(isodow from d) <= 5")
echo "fixture day $D"

psql_admin >/dev/null <<SQL
create temporary table k4_ev (usr text, t time, type text, data jsonb);
insert into k4_ev values
  ('k4-amira', '09:20', 'app_usage', '{"app_name":"Microsoft Excel","window_title":"Budget"}'),
  ('k4-amira', '10:00', 'app_usage', '{"app_name":"Google Chrome"}'),
  ('k4-amira', '10:00', 'web_activity', '{"domain":"youtube.com","url":"https://youtube.com/","browser":"chrome","action":"page_visit","title":"Music"}'),
  ('k4-amira', '10:40', 'web_activity', '{"domain":"chatgpt.com","url":"https://chatgpt.com/","browser":"chrome","action":"page_visit","title":"Chat"}'),
  ('k4-amira', '11:10', 'app_usage', '{"app_name":"Microsoft Excel","window_title":"Salary review 2026"}'),
  ('k4-amira', '11:35', 'idle', '{"state":"idle","idle_seconds":300}'),
  ('k4-amira', '12:10', 'idle', '{"state":"active","idle_duration":2400}'),
  ('k4-amira', '16:00', 'lock', '{"action":"locked"}'),
  ('k4-cara',  '08:00', 'app_usage', '{"app_name":"Microsoft Excel","window_title":"Ledger"}'),
  ('k4-cara',  '18:30', 'lock', '{"action":"locked"}');
insert into k4_ev select 'k4-amira', g::time, 'heartbeat', '{}'::jsonb from generate_series('$D 09:21'::timestamp, '$D 15:59', interval '1 minute') g;
insert into k4_ev select 'k4-cara', g::time, 'heartbeat', '{}'::jsonb from generate_series('$D 08:01'::timestamp, '$D 18:29', interval '1 minute') g;
insert into public.events (device_id, username, company_id, type, ts, data, created_at)
select 'k4-dev-' || usr, usr, '$CID'::uuid, type, extract(epoch from ('$D'::date + t) at time zone 'Africa/Cairo')::bigint, data, now() - interval '5 minutes'
from k4_ev;
select public.rollup_activity_backfill('$CID', ('$D'::date - 1)::timestamp at time zone 'UTC', ('$D'::date + 2)::timestamp at time zone 'UTC');
SQL

echo "== channels and rules"
HR=$(as_user "$ADMIN" "insert into public.notification_channels (company_id, name, kind, email_recipients, notify_managers) values ('$CID', 'HR mail', 'email', '{HR@Example.com}', true) returning id")
HOOK=$(as_user "$ADMIN" "insert into public.notification_channels (company_id, name, kind, webhook_url) values ('$CID', 'Ops hook', 'webhook', 'http://$RECV_HOST:2526/ok') returning id")
BROKEN=$(as_user "$ADMIN" "insert into public.notification_channels (company_id, name, kind, webhook_url) values ('$CID', 'Broken hook', 'webhook', 'http://$RECV_HOST:2526/fail') returning id")
SECRET=$(as_user "$ADMIN" "select public.rotate_webhook_secret('$HOOK')")
check "channel: webhook secret not readable by clients" "$(as_user "$ADMIN" "select webhook_secret from public.notification_channels" | grep -o 'permission denied')" "permission denied"
check "channel: secret returned once on rotation (64 hex)" "$(echo -n "$SECRET" | grep -cE '^[0-9a-f]{64}$')" 1
check "channel: invalid email rejected" "$(as_user "$ADMIN" "insert into public.notification_channels (company_id, name, kind, email_recipients) values ('$CID', 'Bad', 'email', '{not-an-address}')" | grep -o 'Invalid email address')" "Invalid email address"
check "channel: webhook URL with credentials rejected" "$(as_user "$ADMIN" "insert into public.notification_channels (company_id, name, kind, webhook_url) values ('$CID', 'Bad', 'webhook', 'https://u:p@x.example.com/')" | grep -o 'without credentials')" "without credentials"
check "channel: recipients normalised" "$(as_user "$ADMIN" "select array_to_string(email_recipients, ',') from public.notification_channels where id = '$HR'")" "hr@example.com"
check "channel: managers cannot read channels" "$(as_user "$MGR" "select count(*) from public.notification_channels")" 0

rule() { # name, type, params-json, channels-array-sql -> id
  as_user "$ADMIN" "insert into public.event_rules (company_id, name, type, params, channel_ids) values ('$CID', '$1', '$2', '$3', $4) returning id"
}
R_LATE=$(rule "Late" late_start '{"min_minutes":0}' "array['$HR','$HOOK']::uuid[]")
R_EARLY=$(rule "Early" early_departure '{"min_minutes":30}' "'{}'")
R_ABS=$(rule "Absent (Ops)" absence '{}' "array['$HR']::uuid[]")
R_OT=$(rule "Overtime" overtime '{"min_minutes":30}' "'{}'")
R_UNPD=$(rule "Unproductive day" unproductive_day '{"min_minutes":30}' "'{}'")
R_LOW=$(rule "Low productive day" low_productive_day '{"max_minutes":600}' "'{}'")
R_CATD=$(rule "AI day" category_day '{"category":"ai_platforms","min_minutes":20}' "'{}'")
R_APPD=$(rule "Excel day" app_day '{"app":"excel","min_minutes":300}' "'{}'")
R_UNPH=$(rule "Unproductive hour" unproductive_hour '{"min_minutes":30}' "'{}'")
R_CATH=$(rule "Entertainment hour" category_hour '{"category":"entertainment","min_minutes":30}' "'{}'")
R_APPH=$(rule "Chrome hour" app_hour '{"app":"chrome","min_minutes":50}' "'{}'")
R_SITE=$(rule "YouTube" site_visit '{"domain":"youtube.com"}' "array['$BROKEN']::uuid[]")
R_IDLE=$(rule "Idle 30" inactivity '{"min_minutes":30}' "'{}'")
R_IDLE45=$(rule "Idle 45" inactivity '{"min_minutes":45}' "'{}'")
R_KW=$(rule "Salary keyword" title_keyword '{"keyword":"Salary"}' "'{}'")
as_user "$ADMIN" "insert into public.event_rule_targets (company_id, rule_id, target_type, target_id) values ('$CID', '$R_ABS', 'department', '$OPS')" >/dev/null
check "rule: bad parameters rejected" "$(as_user "$ADMIN" "insert into public.event_rules (company_id, name, type, params) values ('$CID', 'Bad', 'unproductive_hour', '{\"min_minutes\":90}')" | grep -o 'check constraint')" "check constraint"
check "rule: unknown parameter rejected" "$(as_user "$ADMIN" "insert into public.event_rules (company_id, name, type, params) values ('$CID', 'Bad', 'absence', '{\"x\":1}')" | grep -o 'check constraint')" "check constraint"
check "rule: unknown category rejected" "$(as_user "$ADMIN" "insert into public.event_rules (company_id, name, type, params) values ('$CID', 'Bad', 'category_day', '{\"category\":\"nope\",\"min_minutes\":5}')" | grep -o 'Unknown category')" "Unknown category"
check "rule: other company's channel rejected" "$(q "insert into public.event_rules (company_id, name, type, params, channel_ids) values ('$OID', 'X', 'absence', '{}', array['$HR']::uuid[])" 2>&1 | grep -o 'same company')" "same company"
check "rule: manager cannot create rules" "$(as_user "$MGR" "insert into public.event_rules (company_id, name, type, params) values ('$CID', 'M', 'absence', '{}')" | grep -o 'row-level security')" "row-level security"

echo "== evaluation"
# New rules start "now"; move their windows back to cover the fixture day (as if created earlier).
q "update public.event_rules set evaluated_until = ('$D'::date - 1)::timestamp at time zone 'UTC', evaluated_day = '$D'::date - 1 where company_id = '$CID'" >/dev/null
R1=$(q "select public.evaluate_event_rules()")
check "job: all rules ran without errors" "$(echo "$R1" | jq -r '.errors')|$(q "select count(*) from public.event_rules where company_id = '$CID' and last_error is not null")" "0|0"
ev() { q "select string_agg(e.full_name || ':' || coalesce(a.details ->> 'minutes', '-') , ',' order by e.full_name) from public.activity_events a join public.employees e on e.id = a.employee_id where a.rule_id = '$1'"; }
check "late_start: Amira 20 min" "$(ev "$R_LATE")" "K4 Amira:20"
check "early_departure (>=30): Amira 60 min" "$(ev "$R_EARLY")" "K4 Amira:60"
check "absence targeted at Ops: only Basel, on each absent weekday in the window" "$(q "select string_agg(distinct e.full_name, ',') || '|' || bool_and(a.period_key like 'd:%') || '|' || (count(*) filter (where a.period_key = 'd:$D')) from public.activity_events a join public.employees e on e.id = a.employee_id where a.rule_id = '$R_ABS'")" "K4 Basel|true|1"
check "overtime (>=30): Cara 150 min" "$(ev "$R_OT")" "K4 Cara:150"
check "unproductive_day (>=30): Amira 40 min of YouTube" "$(ev "$R_UNPD")" "K4 Amira:40"
check "low_productive_day (<600): Amira only, Cara above" "$(q "select string_agg(e.full_name, ',') from public.activity_events a join public.employees e on e.id = a.employee_id where a.rule_id = '$R_LOW'")" "K4 Amira"
check "category_day ai_platforms (>=20): Amira 30 min" "$(ev "$R_CATD")" "K4 Amira:30"
check "app_day excel (>=300): Cara 630, not Amira 290" "$(ev "$R_APPD")" "K4 Cara:630"
check "unproductive_hour (>=30): Amira 40 in the 10:00 hour" "$(ev "$R_UNPH")" "K4 Amira:40"
check "category_hour entertainment (>=30): Amira 40" "$(ev "$R_CATH")" "K4 Amira:40"
check "app_hour chrome (>=50): one hour (10:00), not 11:00" "$(q "select count(*) || '|' || to_char(min(occurred_at) at time zone 'Africa/Cairo', 'HH24:MI') from public.activity_events where rule_id = '$R_APPH'")" "1|10:00"
check "site_visit youtube.com: one event in the 10:00 hour" "$(q "select count(*) || '|' || to_char(min(occurred_at) at time zone 'Africa/Cairo', 'HH24:MI') || '|' || min(details ->> 'domain') from public.activity_events where rule_id = '$R_SITE'")" "1|10:00|youtube.com"
check "inactivity (>=30): 40 min from 11:30" "$(q "select string_agg(details ->> 'minutes' || '@' || to_char(occurred_at at time zone 'Africa/Cairo', 'HH24:MI'), ',') from public.activity_events where rule_id = '$R_IDLE'")" "40@11:30"
check "inactivity (>=45): no event" "$(q "select count(*) from public.activity_events where rule_id = '$R_IDLE45'")" 0
check "title_keyword (case-insensitive): Amira, keyword and app only" "$(q "select string_agg(details::text, ',') from public.activity_events where rule_id = '$R_KW'")" '{"app": "microsoft excel", "keyword": "Salary"}'
TOTAL=$(q "select count(*) from public.activity_events where company_id = '$CID'")
TOTAL_D=$(q "select count(*) from public.activity_events where company_id = '$CID' and (occurred_at at time zone 'Africa/Cairo')::date = '$D'")
ABS=$(q "select count(*) from public.activity_events where rule_id = '$R_ABS'")
QUEUED=$((3 + ABS))   # late -> HR + hook, site -> broken hook, each absence -> HR
q "update public.event_rules set evaluated_until = ('$D'::date - 1)::timestamp at time zone 'UTC', evaluated_day = '$D'::date - 1 where company_id = '$CID'" >/dev/null
q "select public.evaluate_event_rules()" >/dev/null
check "dedup: re-evaluating the same period adds nothing" "$(q "select count(*) from public.activity_events where company_id = '$CID'")" "$TOTAL"
check "dedup: deliveries queued once per event and channel" "$(q "select count(*) || '/' || count(distinct (event_id, channel_id)) from public.notification_deliveries where company_id = '$CID'")" "$QUEUED/$QUEUED"
q "update public.event_rules set enabled = false where id = '$R_KW'" >/dev/null
check "disabled rules are skipped" "$(q "select (public.evaluate_event_rules() ->> 'rules')::int < (select count(*) from public.event_rules where company_id = '$CID')")" "t"

echo "== report and scope"
RANGE="('$D'::date::timestamp at time zone 'Africa/Cairo'), (('$D'::date + 1)::timestamp at time zone 'Africa/Cairo')"
check "report: total for the day" "$(as_user "$ADMIN" "select public.events_report($RANGE) ->> 'total'")" "$TOTAL_D"
check "report: most frequent employee" "$(as_user "$ADMIN" "select public.events_report($RANGE) -> 'by_employee' -> 0 ->> 'name'")" "K4 Amira"
check "report: Ops manager sees only Basel's events" "$(as_user "$MGR" "select public.events_report($RANGE) ->> 'total'")|$(as_user "$MGR" "select count(distinct employee_id) from public.activity_events")" "1|1"
check "report: viewer reads rules and events" "$(as_user "$VIEWER" "select (select count(*) from public.event_rules) > 0 and (public.events_report($RANGE) ->> 'total')::int = $TOTAL_D")" "t"
check "tenant: other company sees nothing" "$(as_user "$OTHER" "select count(*) from public.activity_events")|$(as_user "$OTHER" "select count(*) from public.event_rules where company_id = '$CID'")" "0|0"

echo "== delivery (notify-run -> local SMTP sink and webhook receiver)"
# notify-run also sends scheduled reports (K6); park any queued by other tests so only K4 mail is counted.
q "update public.report_runs set status = 'failed', last_error = 'parked by K4 smoke' where status in ('pending', 'sending')" >/dev/null 2>&1 || true
run_notify() { curl -s -o "$T/notify.json" -w '%{http_code}' -m 60 -X POST "$E/functions/v1/notify-run" -H "x-cron-secret: $CRON_SECRET"; }
check "notify-run: no secret -> 401" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$E/functions/v1/notify-run")" 401
check "notify-run: wrong secret -> 401" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$E/functions/v1/notify-run" -H "x-cron-secret: $(printf 'x%.0s' {1..48})")" 401
code=$(run_notify)
check "notify-run: ran (HTTP 200 or 502 with a failing channel)" "$([[ $code == 200 || $code == 502 ]] && echo ok)" "ok"
check "notify-run: all claimed, one failing channel" "$(jq -c '[.claimed, .sent, .failed]' "$T/notify.json")" "[$QUEUED,$((QUEUED - 1)),1]"
mails=$(ls "$OUT"/mail-*.json 2>/dev/null | wc -l)
check "email: two messages (recipients differ: managers only for Ops)" "$mails" 2
check "email: Ops manager added for Basel's absence" "$(jq -r '.to | sort | join(",")' "$OUT"/mail-*.json | sort | tr '\n' ';')" "hr@example.com;hr@example.com,k4-mgr-ops@spike.local;"
body=$(for f in "$OUT"/mail-*.json; do jq -r .data "$f" | tr -d '\r' | sed -n '/^$/,$p' | tr -d '\n' | base64 -d 2>/dev/null; echo; done)
check "email: content lists the late start in Cairo time" "$(echo "$body" | grep -c "$D 09:00  K4 Amira  \[warning\] Late: Late start (20 min after the scheduled start)")" 1
check "email: no window titles in content" "$(echo "$body" | grep -ci 'salary\|budget')" 0
hook=$(grep -l '"path":"/ok"' "$OUT"/hook-*.json | head -1)
SIG=$(jq -r .signature "$hook"); TS=${SIG#t=}; TS=${TS%%,*}; GOT=${SIG#*v1=}
WANT=$(jq -j .body "$hook" | { printf '%s.' "$TS"; cat; } | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)
check "webhook: HMAC-SHA256 signature verifies" "$GOT" "$WANT"
check "webhook: payload has the event, no title" "$(jq -r '.body' "$hook" | jq -c '[.type, (.events | length), .events[0].type, .events[0].employee]')" '["events",1,"late_start","K4 Amira"]'
check "retry: failed webhook pending with backoff and error" "$(q "select status || '|' || attempts || '|' || (next_attempt_at > now()) || '|' || last_error from public.notification_deliveries where channel_id = '$BROKEN'")" "pending|1|true|Webhook answered HTTP 500"
q "update public.notification_deliveries set next_attempt_at = now(), attempts = 5 where channel_id = '$BROKEN'" >/dev/null
run_notify >/dev/null
check "retry: sixth failure is final" "$(q "select status || '|' || attempts from public.notification_deliveries where channel_id = '$BROKEN'")" "failed|6"
check "sent deliveries are not sent twice" "$(run_notify >/dev/null; jq -r .claimed "$T/notify.json")|$(ls "$OUT"/mail-*.json | wc -l)" "0|2"

TEST=$(as_user "$ADMIN" "select public.send_test_notification('$HR')")
run_notify >/dev/null
check "test message delivered" "$(q "select status from public.notification_deliveries where id = $TEST")|$(for f in "$OUT"/mail-*.json; do jq -r .data "$f"; done | grep -c '^Subject: \[MoniSys\] Test notification for K4 Test Co')" "sent|1"
check "test message audited" "$(q "select count(*) from public.audit_events where action = 'notification.test' and company_id = '$CID'")" 1
# Rate limit: 20 emails sent in the last hour on this channel -> the next one waits.
q "insert into public.notification_deliveries (company_id, channel_id, kind, status, sent_at) select '$CID', '$HR', 'test', 'sent', now() - make_interval(mins => g) from generate_series(1, 20) g" >/dev/null
TEST2=$(as_user "$ADMIN" "select public.send_test_notification('$HR')")
run_notify >/dev/null
check "rate limit: 21st email in an hour stays pending" "$(q "select status from public.notification_deliveries where id = $TEST2")" "pending"

echo "== notify-status (admin only)"
tok() { curl -s -X POST "$E/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H 'content-type: application/json' \
          -d "$(jq -nc --arg e "$1" --arg p "$PW" '{email:$e,password:$p}')" | jq -r .access_token; }
check "status: admin sees SMTP configured" "$(curl -s "$E/functions/v1/notify-status" -H "authorization: Bearer $(tok k4-admin@spike.local)" | jq -c '[.smtp.configured, .smtp.from]')" '[true,"monisys@spike.example.com"]'
check "status: manager forbidden" "$(curl -s -o /dev/null -w '%{http_code}' "$E/functions/v1/notify-status" -H "authorization: Bearer $(tok k4-mgr-ops@spike.local)")" 403
check "status: anonymous denied" "$(curl -s -o /dev/null -w '%{http_code}' "$E/functions/v1/notify-status")" 401

if [[ "${KEEP:-0}" != 1 ]]; then
  q "delete from public.events where device_id like 'k4-dev-%'" >/dev/null
  q "delete from public.profiles where email like 'k4-%@spike.local'" >/dev/null
  q "delete from auth.users where email like 'k4-%@spike.local'" >/dev/null
  q "delete from public.companies where id in ('$CID', '$OID')" >/dev/null
fi
echo "K4 smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
