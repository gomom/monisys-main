#!/usr/bin/env bash
# K5 checks (tasks/k5-analysis.md): activity lanes (merged segments that match the rollups),
# heatmap, best hour, compare, apps & websites, the categorisation queue and categorise action,
# dashboard neutral/idle per employee, scope and validation. Uses the K1 fixtures (runs
# 80-smoke-k1.sh first). Spike database only.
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
# Heatmap hours use each employee's zone (K1 sets Alice to Africa/Cairo); align the company with it.
q "update public.companies set timezone = 'Africa/Cairo' where id = '$CID'" >/dev/null
TZ=$(q "select timezone from public.companies where id='$CID'")
uid() { q "select id from auth.users where email='$1'"; }
ADMIN=$(uid k1-admin-a@spike.local); MGR_ENG=$(uid k1-mgr-eng@spike.local); AUDITOR=$(uid k1-auditor@spike.local); MGR_ALL=$(uid k1-mgr-all@spike.local)
emp() { q "select id from public.employees where company_id='$CID' and full_name='$1'"; }
ALICE=$(emp "K1 Alice"); BOB=$(emp "K1 Bob"); CAROL=$(emp "K1 Carol")
ENG=$(q "select id from public.departments where company_id='$CID' and name='K1 Eng'")
SALES=$(q "select id from public.departments where company_id='$CID' and name='K1 Sales'")
H=$(( $(date +%s) / 3600 * 3600 - 3 * 86400 ))
DAY=$(q "select (to_timestamp($H) at time zone '$TZ')::date")
NEXT=$(q "select ('$DAY'::date + 1)")
echo "fixture day $DAY ($TZ)"

echo "== activity lanes"
L=$(as_user "$ADMIN" "select public.activity_lanes('$DAY', null, array['$ALICE']::uuid[])")
check "lanes: Alice totals equal the rollups (active 3840, idle 900)" "$(echo "$L" | jq -c '.employees[0] | [.name, .active, .idle]')" '["K1 Alice",3840,900]'
check "lanes: merged segments in order (state, app, domain, seconds)" \
  "$(echo "$L" | jq -c '[.employees[0].segments[] | [.state, .app, .domain, (.e - .s)]]')" \
  '[["active","microsoft excel","",600],["active","google chrome","youtube.com",600],["active","google chrome","github.com",300],["idle","google chrome","github.com",900],["active","google chrome","github.com",300],["active","notepad","",300],["active","notepad","",1740]]'
check "lanes: locked time is a gap (Notepad 0:45-0:50, then 1:05 onwards)" "$(echo "$L" | jq '[.employees[0].segments[-2:][] | .s] | .[1] - .[0]')" 1200
check "lanes: segments carry category and rating" "$(echo "$L" | jq -c '[.employees[0].segments[0,1] | [.category, .rating]]')" '[["office","productive"],["entertainment","neutral"]]'
check "lanes: app/site filter keeps only matching segments" "$(as_user "$ADMIN" "select public.activity_lanes('$DAY', null, array['$ALICE']::uuid[], 'GitHub')" | jq -c '[.employees[0].segments[] | .domain] | unique')" '["github.com"]'
check "lanes: paging (total and page size)" "$(as_user "$ADMIN" "select public.activity_lanes('$DAY', null, null, null, 0, 2)" | jq -c '[(.total >= 5), (.employees | length)]')" "[true,2]"
check "lanes: department manager sees own subtree only" "$(as_user "$MGR_ENG" "select public.activity_lanes('$DAY')" | jq -c '[.employees[].name] | sort')" '["K1 Alice","K1 Bob"]'
check "lanes: auditor denied" "$(as_user "$AUDITOR" "select public.activity_lanes('$DAY')" | grep -o 'does not include activity analytics')" "does not include activity analytics"
check "lanes: day out of range rejected" "$(as_user "$ADMIN" "select public.activity_lanes(current_date - 500)" | grep -o 'within the last 400 days')" "within the last 400 days"

echo "== heatmap and best hour"
HM=$(as_user "$ADMIN" "select public.productivity_heatmap('$DAY', '$NEXT')")
DOW=$(q "select extract(isodow from '$DAY'::date)::int")
HR=$(q "select extract(hour from to_timestamp($H) at time zone '$TZ')::int")   # local hour of the fixture
check "heatmap: two hours with active/productive seconds" "$(echo "$HM" | jq -c '[.cells[] | [.dow, .hour, .active, .productive]]')" "[[$DOW,$HR,6900,6000],[$DOW,$((HR + 1)),1980,240]]"
check "heatmap: best hour is the first fixture hour at 87%" "$(echo "$HM" | jq -c '[.best_hour.hour, .best_hour.share]')" "[$HR,87.0]"
check "heatmap: department filter (Eng subtree)" "$(as_user "$ADMIN" "select public.productivity_heatmap('$DAY', '$NEXT', '$ENG')" | jq '[.cells[].active] | add')" 7680
check "heatmap: range over 93 days rejected" "$(as_user "$ADMIN" "select public.productivity_heatmap('$DAY', '$DAY'::date + 120)" | grep -o '1 to 93 days')" "1 to 93 days"

echo "== compare"
C=$(as_user "$ADMIN" "select public.productivity_compare('$DAY', '$NEXT', 'employee', array['$ALICE','$BOB']::uuid[])")
check "compare: two employees, per day active/productive" "$(echo "$C" | jq -c '[.items[] | [.name, .series[0].active, .series[0].productive]] | sort')" '[["K1 Alice",3840,1200],["K1 Bob",3840,3840]]'
check "compare: departments" "$(as_user "$ADMIN" "select public.productivity_compare('$DAY', '$NEXT', 'department', array['$ENG','$SALES']::uuid[])" | jq -c '[.items[] | [.name, .series[0].active]] | sort')" '[["K1 Eng",7680],["K1 Sales",840]]'
check "compare: more than 8 rejected" "$(as_user "$ADMIN" "select public.productivity_compare('$DAY', '$NEXT', 'employee', array_fill('$ALICE'::uuid, array[9]))" | grep -o '1 to 8 items')" "1 to 8 items"
check "compare: manager cannot compare outside scope" "$(as_user "$MGR_ENG" "select public.productivity_compare('$DAY', '$NEXT', 'employee', array['$CAROL']::uuid[])" | grep -o 'outside your scope')" "outside your scope"

echo "== apps & websites"
AW=$(as_user "$ADMIN" "select public.apps_websites('$DAY', '$NEXT', null, 'app')")
check "apps: grouped by app, most used first" "$(echo "$AW" | jq -c '[.items[] | [.name, .active]][:3]')" '[["visual studio code",3840],["notepad",2040],["microsoft excel",1320]]'
check "apps: people per app" "$(echo "$AW" | jq -c '[.items[] | select(.name=="microsoft excel") | .people][0]')" 3
check "websites: grouped by domain" "$(as_user "$ADMIN" "select public.apps_websites('$DAY', '$NEXT', null, 'domain')" | jq -c '[.items[] | [.name, .active, .category]] | sort')" '[["github.com",600,"development"],["youtube.com",600,"entertainment"]]'
check "filter: rating productive" "$(as_user "$ADMIN" "select public.apps_websites('$DAY', '$NEXT', null, 'all', null, 'productive')" | jq '[.items[].active] | add')" 6240
check "filter: category" "$(as_user "$ADMIN" "select public.apps_websites('$DAY', '$NEXT', null, 'all', 'development')" | jq -c '[.items[] | [.name, .domain, .active]] | sort')" '[["google chrome","github.com",600],["visual studio code","",3840]]'
check "totals: active and uncategorised" "$(echo "$AW" | jq -c '[.totals.active, .totals.uncategorized]')" "[8880,2040]"
check "apps: department manager sees own subtree" "$(as_user "$MGR_ENG" "select public.apps_websites('$DAY', '$NEXT')" | jq '.totals.active')" 7680
check "apps: bad kind rejected" "$(as_user "$ADMIN" "select public.apps_websites('$DAY', '$NEXT', null, 'files')" | grep -o 'app, domain or all')" "app, domain or all"

echo "== categorisation queue"
check "queue: notepad waiting (2040 s)" "$(as_user "$ADMIN" "select app || '|' || active_seconds from public.uncategorized_items(30) where app = 'notepad'")" "notepad|2040"
check "queue: managers cannot read it" "$(as_user "$MGR_ALL" "select count(*) from public.uncategorized_items(30)" | grep -o 'Not allowed')" "Not allowed"
NOTEPAD=$(q "select id from public.activity_items where company_id='$CID' and app='notepad' and domain=''")
check "categorise: manager denied" "$(as_user "$MGR_ALL" "select public.categorize_items(array[$NOTEPAD]::bigint[], 'office')" | grep -o 'Not allowed')" "Not allowed"
check "categorise: unknown category rejected" "$(as_user "$ADMIN" "select public.categorize_items(array[$NOTEPAD]::bigint[], 'nope')" | grep -o 'Unknown category')" "Unknown category"
check "categorise: creates an exact app rule at priority 50" "$(as_user "$ADMIN" "select public.categorize_items(array[$NOTEPAD]::bigint[], 'office')")|$(q "select kind || ' ' || match_type || ' ' || pattern || ' ' || category || ' ' || priority from public.classification_rules where company_id='$CID' and lower(pattern)='notepad'")" "1|app exact notepad office 50"
check "categorise: applies to history immediately (Alice productive +2040)" "$(as_user "$ADMIN" "select productive_seconds from public.employee_activity_totals(to_timestamp($H), to_timestamp($H + 7200)) where employee_name = 'K1 Alice'")" 3240
check "categorise: item leaves the queue" "$(as_user "$ADMIN" "select count(*) from public.uncategorized_items(30) where app = 'notepad'")" 0
check "categorise: again updates the same rule" "$(as_user "$ADMIN" "select public.categorize_items(array[$NOTEPAD]::bigint[], 'development')")|$(q "select count(*) || ' ' || min(category) from public.classification_rules where company_id='$CID' and lower(pattern)='notepad'")" "1|1 development"
q "delete from public.classification_rules where company_id='$CID' and lower(pattern)='notepad'" >/dev/null
check "categorise: removing the rule restores uncategorised" "$(q "select category from public.activity_items where id = $NOTEPAD")" "uncategorized"

echo "== dashboard rankings by metric"
check "dashboard: employees report neutral and idle" "$(as_user "$ADMIN" "select public.dashboard_summary(to_timestamp($H), to_timestamp($H + 7200))" | jq -c '[.employees[] | select(.name=="K1 Alice") | [.neutral, .idle]][0]')" "[600,900]"
check "dashboard: departments report neutral and idle" "$(as_user "$ADMIN" "select public.dashboard_summary(to_timestamp($H), to_timestamp($H + 7200))" | jq -c '[.departments[] | select(.name=="K1 Eng") | [.neutral, .idle]][0]')" "[600,900]"

echo "K5 smoke: $pass passed, $fail failed"
[[ $fail -eq 0 ]]
