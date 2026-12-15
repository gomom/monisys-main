#!/usr/bin/env bash
# Settings home (docs/ideas/settings-redesign.md, Phase 1): settings_overview() returns the same
# numbers as direct counts, for the caller's company only; non-admins and anonymous callers are
# refused. Uses the K1 fixtures (runs 80-smoke-k1.sh first). Spike / test stack only.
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
CID=$(q "select id from public.companies where name='Spike Co'"); BID=$(q "select id from public.companies where name='K1 Other Co'")
uid() { q "select id from auth.users where email='$1'"; }
ADMIN=$(uid k1-admin-a@spike.local); ADMIN_B=$(uid k1-admin-b@spike.local); MGR=$(uid k1-mgr-all@spike.local); AUDITOR=$(uid k1-auditor@spike.local)

O=$(as_user "$ADMIN" "select public.settings_overview()")
check "organization counts match the tables" "$(echo "$O" | jq -c '[.organization.employees, .organization.departments]')" \
  "[$(q "select count(*) from public.employees where company_id='$CID' and status='active'"),$(q "select count(*) from public.departments where company_id='$CID'")]"
check "bound employees match identities" "$(echo "$O" | jq '.organization.employees_bound')" \
  "$(q "select count(distinct ei.employee_id) from public.employee_identities ei join public.employees e on e.id = ei.employee_id and e.status='active' where ei.company_id='$CID'")"
check "uncategorised time matches the rollups (last 7 days)" "$(echo "$O" | jq -c '[.labeling.active_seconds_7d, .labeling.uncategorized_seconds_7d]')" \
  "$(q "select json_build_array(coalesce(sum(d.active_seconds),0), coalesce(sum(d.active_seconds) filter (where i.category='uncategorized'),0)) from public.activity_daily d join public.activity_items i on i.id=d.item_id where d.company_id='$CID' and d.day >= current_date - 7" | jq -c .)"
check "users: approved count" "$(echo "$O" | jq '.users.approved')" "$(q "select count(*) from public.profiles where company_id='$CID' and status='approved'")"
check "agents counted for this company only" "$(echo "$O" | jq '.data.agents')" "$(q "select count(*) from public.devices where company_id='$CID'")"
check "retention days from the policy defaults" "$(echo "$O" | jq -c '[.data.screenshot_retention_days, .data.events_retention_days]')" \
  "[$(q "select public.retention_days_for('$CID','screenshots')"),$(q "select public.retention_days_for('$CID','events')")]"
check "license and admins present" "$(echo "$O" | jq -c '[(.security.license.valid != null), (.security.admins >= 1)]')" "[true,true]"
check "other company's admin sees their own numbers" "$(as_user "$ADMIN_B" "select public.settings_overview()" | jq '.organization.departments')" \
  "$(q "select count(*) from public.departments where company_id='$BID'")"
check "manager and auditor refused" "$(as_user "$MGR" "select public.settings_overview()" | grep -o 'Not allowed')|$(as_user "$AUDITOR" "select public.settings_overview()" | grep -o 'Not allowed')" "Not allowed|Not allowed"
check "anonymous refused" "$(psql_admin -tA -c "set role anon" -c "select public.settings_overview()" 2>&1 | grep -o 'permission denied' | head -1)" "permission denied"
check "read-only (STABLE)" "$(q "select provolatile from pg_proc where proname='settings_overview'")" "s"
echo "Settings smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
