#!/usr/bin/env bash
# Settings Phase 4 (tasks/settings-phase4.md): undoable settings record before/after values in the
# audit log; revert_setting_change() undoes a change, an addition or a removal, with a reason, as the
# caller; conflicts, double clicks, other companies, non-admins and unsupported entries are refused.
# Uses the K1 fixtures (runs 80-smoke-k1.sh first). Spike / test stack only.
. "$(dirname "$0")/env.sh"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
E="http://127.0.0.1:$EDGE_PORT"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
q() { psql_admin -tA -c "$1"; }
# as_user <user> <reason-or-empty> <sql>: one transaction as a console user (reason sent like the console does).
as_user() {
  local hdr="{}"
  [[ -n "$2" ]] && hdr="{\"x-change-reason\":\"$(printf '%s' "$2" | base64 -w0)\"}"
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" \
    -c "select set_config('request.headers', '$hdr', true)" -c "$3" -c "commit" 2>&1 \
    | grep -v '^QUERY:\|^CONTEXT:\|^  \|^BEGIN$\|^SET$\|^COMMIT$\|^ROLLBACK$\|^{\|^HINT:' | sed -E 's/^psql:[^E]*ERROR:  /ERROR: /' || true
}
# undo <user> <audit id> <reason>: the RPC as the console calls it; prints the result or the error hint.
undo() {
  psql_admin -tA -c "begin" -c "set local role authenticated" \
    -c "set local request.jwt.claims to '{\"sub\":\"$1\",\"role\":\"authenticated\"}'" \
    -c "\\set VERBOSITY verbose" -c "select public.revert_setting_change($2, \$r\$$3\$r\$) ->> 'undo'" -c "commit" 2>&1 \
    | grep -oE '^(restored|removed|added_back)$|HINT:  [a-z_]+|ERROR:  [A-Z0-9]+: (Not allowed|Change not found)' | sed -E 's/HINT:  //; s/ERROR:  [A-Z0-9]+: //' | head -1
}
b64url() { base64 -w0 | tr '+/' '-_' | tr -d '='; }
jwt_for() { # user id -> short-lived access token signed with this stack's JWT secret
  local h p s
  h=$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)
  p=$(printf '{"sub":"%s","role":"authenticated","aud":"authenticated","exp":%s}' "$1" "$(( $(date +%s) + 600 ))" | b64url)
  s=$(printf '%s.%s' "$h" "$p" | openssl dgst -sha256 -hmac "$JWT_SECRET" -binary | b64url)
  printf '%s.%s.%s' "$h" "$p" "$s"
}
# api_undo <user> <audit id> <reason>: through the REST API like the console; prints "<http status>|<hint>".
api_undo() {
  local out code
  out=$(curl -s -m 15 -w '\n%{http_code}' -X POST "$E/rest/v1/rpc/revert_setting_change" -H "apikey: $ANON_KEY" \
    -H "authorization: Bearer $(jwt_for "$1")" -H 'content-type: application/json' \
    --data "{\"p_audit_id\": $2, \"p_reason\": \"$3\"}")
  code=${out##*$'\n'}
  printf '%s|%s' "$code" "$(printf '%s' "${out%$'\n'*}" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("hint") or "" if isinstance(d, dict) else "ok")' 2>/dev/null)"
}
last_id() { q "select id from public.audit_events where action = '$1' order by id desc limit 1"; }
det() { q "select details #>> '{$2}' from public.audit_events where id = $1"; }

bash "$(dirname "$0")/80-smoke-k1.sh" > "$T/k1.log" 2>&1 || { echo "K1 fixtures failed:"; tail -5 "$T/k1.log"; exit 1; }
CID=$(q "select id from public.companies where name='Spike Co'")
uid() { q "select id from auth.users where email='$1'"; }
ADMIN=$(uid k1-admin-a@spike.local); ADMIN_B=$(uid k1-admin-b@spike.local); MGR=$(uid k1-mgr-all@spike.local); AUD=$(uid k1-auditor@spike.local)
q "delete from public.retention_policies where company_id = '$CID'" >/dev/null
q "delete from public.work_calendar_days where company_id = '$CID' and name like 'K96%'" >/dev/null
q "delete from public.work_schedules where company_id = '$CID' and name like 'K96%'" >/dev/null
q "delete from public.classification_rules where company_id = '$CID' and pattern like 'k96%'" >/dev/null
ret() { q "select coalesce((select retention_days::text from public.retention_policies where company_id = '$CID' and data_type = 'events'), 'none')"; }

echo "== values recorded"
as_user "$ADMIN" "" "insert into public.retention_policies (company_id, data_type, retention_days) values ('$CID', 'events', 400)" >/dev/null
INS=$(last_id retention_policies.insert)
check "an addition records the key and the new values" "$(det "$INS" key,data_type)|$(det "$INS" after,retention_days)|$(det "$INS" after,updated_at)" "events|400|"
as_user "$ADMIN" "Legal asked for 200 days" "update public.retention_policies set retention_days = 200 where company_id = '$CID' and data_type = 'events'" >/dev/null
UPD=$(last_id retention_policies.update)
check "a change records before and after of the changed columns only" "$(det "$UPD" before,retention_days)|$(det "$UPD" after,retention_days)|$(q "select (details->'before') ? 'updated_by' from public.audit_events where id = $UPD")" "400|200|f"
as_user "$ADMIN" "" "update public.user_roles set department_id = department_id where user_id = '$MGR'" >/dev/null
check "tables outside the list keep recording column names only" "$(q "select count(*) from public.audit_events where target_type in ('user_roles', 'employees', 'profiles') and (details ? 'before' or details ? 'after' or details ? 'row')")" 0
BIG=$(python3 -c 'import json; print(json.dumps([{"start":"12:00","end":"12:30","label":"x"*40}]*120))')
# Valid settings are far below the 8 KB limit; the schedule guard is lifted inside a rolled-back
# transaction to reach the fallback.
check "a value too large for the log is marked, and the change still saves" "$(psql_admin -tA -c "begin" -c "alter table public.work_schedules disable trigger user" -c "alter table public.work_schedules drop constraint work_schedules_breaks_check" \
  -c "alter table public.work_schedules enable trigger audit_row_change" \
  -c "insert into public.work_schedules (company_id, name, workdays, start_time, end_time, breaks) values ('$CID', 'K96 Big', '{1,2,3}', '09:00', '17:00', '$BIG'::jsonb)" \
  -c "select (select count(*) from public.work_schedules where name = 'K96 Big') || '|' || (select details ->> 'values_omitted' from public.audit_events where action = 'work_schedules.insert' order by id desc limit 1)" \
  -c "rollback" 2>&1 | grep -E '^[0-9]+\|')" "1|true"
q "delete from public.event_rules where company_id = '$CID' and name like 'K96%'" >/dev/null
RID=$(q "insert into public.event_rules (company_id, name, type, params, severity) values ('$CID', 'K96 rule', 'absence', '{}', 'info') returning id")
q "update public.event_rules set evaluated_until = now(), last_run_at = now() where id = '$RID'" >/dev/null
check "a bookkeeping-only update stores no values" "$(q "select (details ? 'before')::text from public.audit_events where action = 'event_rules.update' order by id desc limit 1")" "false"
q "delete from public.event_rules where id = '$RID'" >/dev/null

echo "== who may undo"
check "a reason is required" "$(undo "$ADMIN" "$UPD" "")|$(undo "$ADMIN" "$UPD" "ok")" "change_reason_required|change_reason_required"
check "managers and auditors are refused" "$(undo "$MGR" "$UPD" "Trying as a manager")|$(undo "$AUD" "$UPD" "Trying as an auditor")" "Not allowed|Not allowed"
check "another company's admin cannot see the entry" "$(undo "$ADMIN_B" "$UPD" "Trying from Other Co")" "Change not found"
check "an unknown entry is not found" "$(undo "$ADMIN" 999999999 "No such entry here")" "Change not found"
check "nothing changed after the refusals" "$(ret)" "200"

echo "== undo a change"
check "an older change cannot be undone while a newer one is in place" "$(undo "$ADMIN" "$INS" "Remove the override")|$(ret)" "revert_conflict|200"
check "undo restores the old value" "$(undo "$ADMIN" "$UPD" "Legal reversed its advice")|$(ret)" "restored|400"
REV=$(last_id retention_policies.update)
check "the undo is audited with its reason and the entry it reverts" "$(q "select purpose from public.audit_events where id = $REV")|$(det "$REV" reverts)" "Legal reversed its advice|$UPD"
check "over the API a conflict is a plain 400 (clients must not retry it)" "$(api_undo "$ADMIN" "$UPD" "Clicked twice by mistake")" "400|revert_conflict"
check "a second click on the same undo is refused (no double change)" "$(undo "$ADMIN" "$UPD" "Clicked twice by mistake")|$(ret)" "revert_conflict|400"
check "undoing the undo works; the Phase 2 guard accepts its reason" "$(undo "$ADMIN" "$REV" "Back to 200 after all")|$(ret)" "restored|200"
check "conflicts follow the current value: back at 400, the addition can be undone" "$(undo "$ADMIN" "$(last_id retention_policies.update)" "Return to 400 days")|$(undo "$ADMIN" "$INS" "Use the default period again")|$(ret)" "restored|removed|none"

echo "== undo an addition"
as_user "$ADMIN" "" "insert into public.work_calendar_days (company_id, day, kind, name) values ('$CID', '2027-01-07', 'holiday', 'K96 holiday')" >/dev/null
HOL=$(last_id work_calendar_days.insert)
check "undo removes what was added" "$(undo "$ADMIN" "$HOL" "Added by mistake")|$(q "select count(*) from public.work_calendar_days where name = 'K96 holiday'")" "removed|0"
check "undoing it again: already removed" "$(undo "$ADMIN" "$HOL" "Clicked twice by mistake")" "revert_conflict"

echo "== undo a removal"
CR=$(as_user "$ADMIN" "" "insert into public.classification_rules (company_id, kind, match_type, pattern, category, priority, enabled) values ('$CID', 'app', 'exact', 'k96-editor', 'development', 50, true) returning id")
as_user "$ADMIN" "" "delete from public.classification_rules where id = '$CR'" >/dev/null
DEL=$(last_id classification_rules.delete)
check "undo adds the removed rule back with the same id and values" "$(undo "$ADMIN" "$DEL" "Still needed by the dev team")|$(q "select pattern || ',' || category || ',' || priority from public.classification_rules where id = '$CR'")" "added_back|k96-editor,development,50"
check "undoing the removal twice is refused" "$(undo "$ADMIN" "$DEL" "Clicked twice by mistake")" "revert_conflict"

echo "== not undoable"
check "role changes cannot be undone here" "$(undo "$ADMIN" "$(last_id user_roles.update)" "Undo a role change")" "revert_unsupported"
OMIT=$(q "select public._audit_insert('$CID', '$ADMIN', 'user', 'work_schedules.insert', 'work_schedules', gen_random_uuid()::text, 'success', null, '{\"values_omitted\":true,\"key\":{\"id\":\"x\"}}')")
check "an entry stored without values cannot be undone" "$(undo "$ADMIN" "$OMIT" "Undo the big schedule")" "revert_unsupported"
OLD=$(q "select public._audit_insert('$CID', '$ADMIN', 'user', 'retention_policies.update', 'retention_policies', null, 'success', null, '{\"changed_columns\":[\"retention_days\"]}')")
check "an entry from before this phase cannot be undone" "$(undo "$ADMIN" "$OLD" "Undo an old change")" "revert_unsupported"

echo "== integrity"
as_user "$ADMIN" "" "insert into public.work_calendar_days (company_id, day, kind, name) values ('$CID', '2027-01-08', 'holiday', 'K96 leak')" >/dev/null
LEAK=$(last_id work_calendar_days.insert)
check "the reason setting does not leak past the undo" "$(psql_admin -tA -c "begin" -c "set local role authenticated" -c "set local request.jwt.claims to '{\"sub\":\"$ADMIN\",\"role\":\"authenticated\"}'" -c "select public.revert_setting_change($LEAK, 'Leak check reason') is not null" -c "select coalesce(public.change_reason(), '<none>')" -c "rollback" 2>&1 | grep -v '^BEGIN\|^SET\|^ROLLBACK' | tr '\n' '|')" "t|<none>|"
check "audit chain still verifies" "$(as_user "$ADMIN" "" "select count(*) from public.verify_audit_chain()")" 0

q "delete from public.retention_policies where company_id = '$CID'" >/dev/null
q "delete from public.work_schedules where company_id = '$CID' and name like 'K96%'" >/dev/null
q "delete from public.classification_rules where company_id = '$CID' and pattern like 'k96%'" >/dev/null
q "delete from public.work_calendar_days where company_id = '$CID' and name like 'K96%'" >/dev/null
echo "Settings history smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
