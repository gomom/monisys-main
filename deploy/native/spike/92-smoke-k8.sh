#!/usr/bin/env bash
# K8 checks (tasks/k8-open-items.md): auditors no longer read raw monitoring data but keep the audit
# log, DLP policies and colleagues' names; other staff roles unchanged; the cleanup job marks devices
# offline after 3 minutes without a check-in. Uses the K1 fixtures (runs 80-smoke-k1.sh first).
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
uid() { q "select id from auth.users where email='$1'"; }
ADMIN=$(uid k1-admin-a@spike.local); MGR_ALL=$(uid k1-mgr-all@spike.local); AUDITOR=$(uid k1-auditor@spike.local)
H=$(( $(date +%s) / 3600 * 3600 - 3 * 86400 ))
q "insert into public.alerts (device_id, type, severity, message, username, company_id, ts) values ('k1-dev-1', 'idle', 'low', 'k8', 'k1-alice', '$CID', $H)" >/dev/null
q "insert into public.sessions (device_id, company_id, username, login_time) values ('k1-dev-1', '$CID', 'k8-user', to_timestamp($H))" >/dev/null
q "insert into public.usb_events (device_id, company_id, ts) values ('k1-dev-1', '$CID', $H + 1)" >/dev/null

echo "== auditor scope"
for t in events alerts sessions devices usb_events activity_items; do
  n=$(q "select count(*) from public.$t where company_id = '$CID'")
  check "$t: admin and manager unchanged ($n), auditor none" \
    "$(as_user "$ADMIN" "select count(*) from public.$t")|$(as_user "$MGR_ALL" "select count(*) from public.$t")|$(as_user "$AUDITOR" "select count(*) from public.$t")" "$n|$n|0"
done
check "auditor: audit log still readable" "$(as_user "$AUDITOR" "select count(*) > 0 from public.audit_events")" t
check "auditor: DLP policies still readable (same as admin)" "$(as_user "$AUDITOR" "select count(*) from public.dlp_policies")" "$(as_user "$ADMIN" "select count(*) from public.dlp_policies")"
check "auditor: colleagues' names for the audit log" "$(as_user "$AUDITOR" "select count(*) from public.profiles")" "$(as_user "$ADMIN" "select count(*) from public.profiles")"
check "auditor: configuration still readable (departments)" "$(as_user "$AUDITOR" "select count(*) > 0 from public.departments")" t
check "auditor: screenshots and analytics still refused" \
  "$(as_user "$AUDITOR" "select count(*) from public.screenshots")|$(as_user "$AUDITOR" "select public.activity_lanes(current_date)" | grep -o 'does not include activity analytics')" "0|does not include activity analytics"
check "gate: staff roles" "$(q "select pg_get_functiondef('public.can_view_monitoring'::regproc) ~ 'admin.*manager.*viewer.*analyst' and pg_get_functiondef('public.can_view_monitoring'::regproc) !~ 'auditor'")" t

echo "== device online status"
q "delete from public.devices where device_id like 'k8-dev-%';
   insert into public.devices (device_id, company_id, status, last_seen) values
     ('k8-dev-1', '$CID', 'online', now() - interval '10 minutes'),
     ('k8-dev-2', '$CID', 'online', now() - interval '30 seconds'),
     ('k8-dev-3', '$CID', 'online', null)" >/dev/null
q "update public.sessions set status = 'active', last_activity = now() - interval '5 minutes' where username = 'k8-user'" >/dev/null
R=$(q "select public.cleanup_stale_sessions()")
check "cleanup: stale device offline, fresh device stays online, never-seen device offline" \
  "$(q "select string_agg(device_id || '=' || status, ',' order by device_id) from public.devices where company_id = '$CID' and device_id like 'k8-dev-%'")" "k8-dev-1=offline,k8-dev-2=online,k8-dev-3=offline"
check "cleanup: still marks stale sessions idle and returns their count" "$(q "select status from public.sessions where username = 'k8-user'")|$([[ "$R" -ge 1 ]] && echo ok)" "idle|ok"
check "cleanup: not callable by users" "$(as_user "$ADMIN" "select public.cleanup_stale_sessions()" | grep -o 'permission denied')" "permission denied"
check "cleanup job still scheduled every 5 minutes" "$(q "select schedule from cron.job where jobname = 'cleanup-stale-sessions'")" "*/5 * * * *"

q "delete from public.devices where device_id like 'k8-dev-%'; delete from public.alerts where message = 'k8'; delete from public.sessions where username = 'k8-user'; delete from public.usb_events where company_id = '$CID' and ts = $H + 1" >/dev/null
echo "K8 smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
