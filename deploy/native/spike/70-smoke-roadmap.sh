#!/usr/bin/env bash
# End-to-end checks for roadmap Phases 1-3 (timeline, privacy, audit, evidence, screenshot
# policy, pauses, DLP policies + signed bundles, retention) through the native edge.
# Creates test rows in the spike database only.
. "$(dirname "$0")/env.sh"
E="http://127.0.0.1:$EDGE_PORT"
T="$SPIKE_RUN/tmp"; mkdir -p "$T"
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
code() { curl -s -o "$T/body" -w '%{http_code}' -m 30 "$@"; }
J='content-type: application/json'
DEV=spike-dev-01
NOW=$(date +%s)

body=$(jq -nc --arg e admin@spike.local --arg p "$ADMIN_PASSWORD" '{email:$e,password:$p}')
code -X POST "$E/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H "$J" -d "$body" >/dev/null
TOKEN=$(jq -r .access_token "$T/body")
ADMIN_ID=$(jq -r .user.id "$T/body")
A=(-H "apikey: $ANON_KEY" -H "authorization: Bearer $TOKEN")
CID=$(psql_admin -tAc "select id from public.companies where name='Spike Co'")
KEY="msk_$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')"
psql_admin -c "insert into public.agent_keys (company_id, name, key_prefix, key_hash) values ('$CID', 'roadmap-$RANDOM', '${KEY:0:8}', '$(printf '%s' "$KEY" | sha256sum | cut -d' ' -f1)')" >/dev/null
ingest() { code -X POST "$E/functions/v1/agent-ingest" -H "x-api-key: $KEY" -H "$J" -d "$1"; }
rpc() { code -X POST "$E/rest/v1/rpc/$1" "${A[@]}" -H "$J" -d "$2"; }
FROM=$(date -u -d '-1 day' +%FT%TZ); TO=$(date -u -d '+1 hour' +%FT%TZ)

echo "== Phase 1: timeline, classification, privacy"
psql_admin -c "delete from public.classification_rules where company_id='$CID' and kind='domain' and lower(pattern)='example.com'" >/dev/null  # re-runnable
check "rules: add domain classification" "$(code -X POST "$E/rest/v1/classification_rules" "${A[@]}" -H "$J" -d "{\"company_id\":\"$CID\",\"kind\":\"domain\",\"match_type\":\"domain_suffix\",\"pattern\":\"example.com\",\"category\":\"work-sites\",\"priority\":$((RANDOM % 9000 + 10))}")" 201
check "rules: add privacy redact (url contains /secret)" "$(code -X POST "$E/rest/v1/privacy_rules" "${A[@]}" -H "$J" -d "{\"company_id\":\"$CID\",\"field\":\"url\",\"match_type\":\"contains\",\"pattern\":\"/secret-$NOW\",\"action\":\"redact\"}")" 201
check "rules: add privacy exclude (search contains salary)" "$(code -X POST "$E/rest/v1/privacy_rules" "${A[@]}" -H "$J" -d "{\"company_id\":\"$CID\",\"field\":\"search_query\",\"match_type\":\"contains\",\"pattern\":\"salary-$NOW\",\"action\":\"exclude\"}")" 201
check "rules: anon has no access to privacy rules" "$(code "$E/rest/v1/privacy_rules?select=id" -H "apikey: $ANON_KEY")" 401

ingest "{\"device_id\":\"$DEV\",\"username\":\"spike-user\",\"events\":[
 {\"type\":\"web_activity\",\"ts\":$NOW,\"data\":{\"url\":\"https://docs.example.com/secret-$NOW/plan\",\"domain\":\"docs.example.com\",\"title\":\"Q4 plan\",\"duration_seconds\":120,\"message\":\"Visited docs\"}},
 {\"type\":\"search_query\",\"ts\":$NOW,\"data\":{\"query\":\"my salary-$NOW\",\"engine\":\"google\"}},
 {\"type\":\"app_usage\",\"ts\":$((NOW-60)),\"data\":{\"app_name\":\"Terminal\"}}]}" >/dev/null
check "ingest: one event redacted" "$(jq -r .redacted_events "$T/body")" 1
check "ingest: one event excluded by privacy" "$(jq -r '.skipped_by_policy.privacy_excluded // 0' "$T/body")" 1
check "db: URL stored redacted, marker set" "$(psql_admin -tAc "select (data->>'url')||'|'||(data->'_redacted'->>0) from public.events where device_id='$DEV' and type='web_activity' and ts=$NOW")" "[redacted]|url"
check "db: excluded search never stored" "$(psql_admin -tAc "select count(*) from public.events where device_id='$DEV' and data::text like '%salary-$NOW%'")" 0

rpc get_activity_timeline "{\"_from\":\"$FROM\",\"_to\":\"$TO\",\"_search\":\"docs.example.com\"}" >/dev/null
check "timeline: classified, redacted, reported duration" "$(jq -r '[.[] | select(.event_ts=='$NOW')][0] | "\(.category)|\(.redacted)|\(.duration_seconds)|\(.duration_source)"' "$T/body")" "work-sites|true|120|reported"
rpc get_activity_timeline "{\"_from\":\"$FROM\",\"_to\":\"$TO\",\"_types\":[\"app_usage\"],\"_limit\":1}" >/dev/null
check "timeline: page size honoured" "$(jq -r 'length' "$T/body")" 1
FIRST_TS=$(jq -r '.[0].event_ts' "$T/body"); FIRST_ID=$(jq -r '.[0].id' "$T/body")
rpc get_activity_timeline "{\"_from\":\"$FROM\",\"_to\":\"$TO\",\"_types\":[\"app_usage\"],\"_cursor_ts\":$FIRST_TS,\"_cursor_id\":\"$FIRST_ID\",\"_limit\":500}" >/dev/null
check "timeline: next page excludes the cursor row" "$(jq -r --arg id "$FIRST_ID" '[.[] | select(.id==$id)] | length' "$T/body")" 0
check "timeline: >31 day range rejected" "$(rpc get_activity_timeline "{\"_from\":\"2026-01-01T00:00:00Z\",\"_to\":\"2026-03-01T00:00:00Z\"}")" 400
check "timeline: anon denied" "$(code -X POST "$E/rest/v1/rpc/get_activity_timeline" -H "apikey: $ANON_KEY" -H "$J" -d "{\"_from\":\"$FROM\",\"_to\":\"$TO\"}")" 401

echo "== Phase 2: audit, evidence, screenshot policy, pauses"
check "audit: client may log activity.export" "$(rpc log_audit_event '{"_action":"activity.export","_target_type":"timeline","_details":{"rows":3}}')" 200
check "audit: client cannot log arbitrary actions" "$(rpc log_audit_event '{"_action":"policy.approve"}')" 400
check "audit: rows are immutable via API" "$(code -X PATCH "$E/rest/v1/audit_events?id=gt.0" "${A[@]}" -H "$J" -d '{"outcome":"denied"}')" 403
check "audit: privacy rule change was audited" "$(psql_admin -tAc "select count(*) > 0 from public.audit_events where action='privacy_rules.insert' and company_id='$CID'")" t
check "audit: chain verifies" "$(rpc verify_audit_chain '{}'; jq -r 'length' "$T/body")" "2000"

SHOT=$(psql_admin -tAc "select id from public.screenshots where company_id='$CID' and image_url like '$CID/%' order by ts desc limit 1")
ev() { code -X POST "$E/functions/v1/evidence-url" -H "authorization: Bearer $TOKEN" -H "$J" -d "$1"; }
check "evidence: purpose required" "$(ev "{\"screenshot_id\":\"$SHOT\",\"purpose\":\"short\"}")" 400
check "evidence: unauthenticated denied" "$(code -X POST "$E/functions/v1/evidence-url" -H "$J" -d "{\"screenshot_id\":\"$SHOT\",\"purpose\":\"Investigating spike test\"}")" 401
check "evidence: admin with purpose gets a link" "$(ev "{\"screenshot_id\":\"$SHOT\",\"purpose\":\"Investigating spike test $NOW\"}")" 200
URL=$(jq -r .url "$T/body")
check "evidence: link is API-relative" "${URL:0:25}" "/storage/v1/object/sign/s"
check "evidence: link serves the image" "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$E$URL")" 200
check "evidence: view audited with purpose" "$(psql_admin -tAc "select count(*) from public.audit_events where action='evidence.screenshot_view' and outcome='success' and purpose='Investigating spike test $NOW'")" 1

JPEG=$(printf '\xff\xd8\xff\xe0\x00\x10JFIF\x00spike' | base64 -w0)
POL=$(psql_admin -tAc "insert into public.screenshot_policies (company_id, scope_type, enabled) values ('$CID','company',false) returning id")
ingest "{\"device_id\":\"$DEV\",\"username\":\"spike-user\",\"events\":[{\"type\":\"screenshot\",\"ts\":$NOW,\"data\":{\"image_base64\":\"$JPEG\"}}]}" >/dev/null
check "policy: disabled screenshots dropped at ingest" "$(jq -r '"\(.screenshots_count)|\(.skipped_by_policy.screenshot_disabled // 0)"' "$T/body")" "0|1"
psql_admin -c "update public.screenshot_policies set enabled = true, blur_mode = 'blur', schedule_days = '{1,2,3,4,5,6,7}', schedule_start = '00:00', schedule_end = '23:59' where id = '$POL'" >/dev/null
ingest "{\"device_id\":\"$DEV\",\"username\":\"spike-user\",\"events\":[{\"type\":\"screenshot\",\"ts\":$NOW,\"data\":{\"image_base64\":\"$JPEG\"}}]}" >/dev/null
check "policy: unblurred screenshot refused under blur" "$(jq -r '.skipped_by_policy.screenshot_unblurred // 0' "$T/body")" 1
ingest "{\"device_id\":\"$DEV\",\"username\":\"spike-user\",\"events\":[{\"type\":\"screenshot\",\"ts\":$NOW,\"data\":{\"image_base64\":\"$JPEG\",\"redaction\":\"blurred\"}}]}" >/dev/null
check "policy: blurred screenshot stored with marker + deadline" "$(jq -r .screenshots_count "$T/body")|$(psql_admin -tAc "select redaction||'|'||(retention_until is not null) from public.screenshots where company_id='$CID' order by created_at desc limit 1")" "1|blurred|true"
psql_admin -c "delete from public.screenshot_policies where id = '$POL'" >/dev/null

PAUSE_FROM=$(date -u -d '-1 hour' +%FT%TZ); PAUSE_TO=$(date -u -d '+1 hour' +%FT%TZ)
check "pause: admin requests pause" "$(code -X POST "$E/rest/v1/monitoring_pauses" "${A[@]}" -H "$J" -H 'Prefer: return=representation' -d "{\"company_id\":\"$CID\",\"device_id\":\"$DEV\",\"reason\":\"spike pause test\",\"starts_at\":\"$PAUSE_FROM\",\"ends_at\":\"$PAUSE_TO\"}")" 201
PID=$(jq -r '.[0].id' "$T/body")
check "pause: requester cannot approve own pause" "$(code -X PATCH "$E/rest/v1/monitoring_pauses?id=eq.$PID" "${A[@]}" -H "$J" -d '{"status":"approved"}')" 403
psql_admin -c "update public.monitoring_pauses set status='approved' where id='$PID'" >/dev/null   # second approver (system session)
ingest "{\"device_id\":\"$DEV\",\"username\":\"spike-user\",\"events\":[{\"type\":\"app_usage\",\"ts\":$NOW,\"data\":{\"app_name\":\"PausedApp\"}},{\"type\":\"usb\",\"ts\":$NOW,\"data\":{\"action\":\"connected\",\"usb_device_name\":\"Stick\"}}]}" >/dev/null
check "pause: activity dropped, security event kept" "$(jq -r '"\(.skipped_by_policy.paused // 0)|\(.events_count)"' "$T/body")" "1|1"
psql_admin -c "update public.monitoring_pauses set status='cancelled' where id='$PID'" >/dev/null

echo "== Phase 3: DLP policies, signed bundles, simulation"
check "dlp: create monitor policy (draft)" "$(code -X POST "$E/rest/v1/dlp_policies" "${A[@]}" -H "$J" -H 'Prefer: return=representation' -d "{\"company_id\":\"$CID\",\"name\":\"Watch example.com $NOW\",\"enabled\":true,\"conditions\":{\"event_types\":[\"web_activity\"],\"domains\":[\"example.com\"]},\"action\":\"notify\",\"status\":\"draft\"}")" 201
MON=$(jq -r '.[0].id' "$T/body")
check "dlp: activate low-impact policy" "$(rpc approve_dlp_policy "{\"_policy_id\":\"$MON\",\"_expected_version\":1}"; jq -r .status "$T/body")" "200active"
check "dlp: stale version rejected (409)" "$(rpc approve_dlp_policy "{\"_policy_id\":\"$MON\",\"_expected_version\":99}")" 409
check "dlp: block without removable media rejected by DB" "$(code -X POST "$E/rest/v1/dlp_policies" "${A[@]}" -H "$J" -d "{\"company_id\":\"$CID\",\"name\":\"bad\",\"conditions\":{\"apps\":[\"x\"]},\"action\":\"block\"}")" 400
check "dlp: unknown condition key rejected by DB" "$(code -X POST "$E/rest/v1/dlp_policies" "${A[@]}" -H "$J" -d "{\"company_id\":\"$CID\",\"name\":\"bad\",\"conditions\":{\"regex\":[\"x\"]},\"action\":\"monitor\"}")" 400
code -X POST "$E/rest/v1/dlp_policies" "${A[@]}" -H "$J" -H 'Prefer: return=representation' -d "{\"company_id\":\"$CID\",\"name\":\"Block USB $NOW\",\"enabled\":true,\"conditions\":{\"removable_media\":true},\"action\":\"block\",\"status\":\"active\"}" >/dev/null
BLK=$(jq -r '.[0].id' "$T/body")
check "dlp: high-impact insert forced to pending approval" "$(jq -r '.[0].status' "$T/body")" pending_approval
check "dlp: same admin cannot approve block (two-person)" "$(rpc approve_dlp_policy "{\"_policy_id\":\"$BLK\",\"_expected_version\":1}")" 403
check "dlp: history recorded" "$(psql_admin -tAc "select count(*) >= 2 from public.dlp_policy_history where policy_id='$MON'")" t

check "bundle: public key endpoint" "$(code "$E/functions/v1/policy-bundle?public_key=1")" 200
PUB=$(jq -r .public_key "$T/body"); KID=$(jq -r .key_id "$T/body")
check "bundle: device bundle issued" "$(code "$E/functions/v1/policy-bundle?device_id=$DEV" -H "x-api-key: $KEY")" 200
cp "$T/body" "$T/bundle.json"
jq -j .payload "$T/bundle.json" > "$T/payload.bin"
jq -r .signature "$T/bundle.json" | base64 -d > "$T/sig.bin"
{ printf '302a300506032b6570032100' | xxd -r -p; printf '%s' "$PUB" | base64 -d; } > "$T/pub.der"
check "bundle: Ed25519 signature verifies (openssl)" "$(openssl pkeyutl -verify -pubin -inkey "$T/pub.der" -keyform DER -rawin -in "$T/payload.bin" -sigfile "$T/sig.bin" >/dev/null 2>&1 && echo ok)" ok
printf 'X' >> "$T/payload.bin"
check "bundle: tampered payload fails verification" "$(openssl pkeyutl -verify -pubin -inkey "$T/pub.der" -keyform DER -rawin -in "$T/payload.bin" -sigfile "$T/sig.bin" >/dev/null 2>&1 && echo ok || echo rejected)" rejected
check "bundle: key id matches, active notify policy included, pending block excluded" \
  "$(jq -r .key_id "$T/bundle.json")|$(jq -r '.payload | fromjson | [.policies[].id] | (index("'"$MON"'") != null) and (index("'"$BLK"'") == null)' "$T/bundle.json")" "$KID|true"
VER=$(jq -r .version "$T/bundle.json")
check "bundle: unchanged content -> 304" "$(code "$E/functions/v1/policy-bundle?device_id=$DEV" -H "x-api-key: $KEY" -H "If-None-Match: \"$VER\"")" 304
check "bundle: bad agent key -> 401" "$(code "$E/functions/v1/policy-bundle?device_id=$DEV" -H "x-api-key: msk_wrong_key_123456")" 401

sim() { code -X POST "$E/functions/v1/policy-simulate" -H "authorization: Bearer $TOKEN" -H "$J" -d "$1"; }
check "simulate: draft matches the redacted example.com visit" "$(sim "{\"policy\":{\"conditions\":{\"domains\":[\"example.com\"]},\"action\":\"notify\"},\"from\":\"$FROM\",\"to\":\"$TO\"}"; jq -r '.matched >= 1' "$T/body")" "200true"
check "simulate: invalid draft rejected" "$(sim "{\"policy\":{\"conditions\":{\"regex\":[\"x\"]}},\"from\":\"$FROM\",\"to\":\"$TO\"}")" 400
check "simulate: require_approval refused as unenforceable" "$(sim "{\"policy\":{\"conditions\":{\"apps\":[\"x\"]},\"action\":\"require_approval\"},\"from\":\"$FROM\",\"to\":\"$TO\"}")" 400

ingest "{\"device_id\":\"$DEV\",\"username\":\"spike-user\",\"policy_version\":$VER,\"policy_status\":\"enforced\",\"events\":[]}" >/dev/null
check "agent status: policy version/status stored on device" "$(psql_admin -tAc "select policy_version||'|'||policy_status from public.devices where device_id='$DEV'")" "$VER|enforced"
check "agent status: invalid status rejected" "$(ingest "{\"device_id\":\"$DEV\",\"username\":\"spike-user\",\"policy_status\":\"hacked\",\"events\":[]}")" 400

echo "== Phase 2: retention"
check "retention: wrong secret -> 401" "$(code -X POST "$E/functions/v1/retention-run" -H 'x-cron-secret: nope')" 401
OLD_TS=$((NOW - 400*86400))
psql_admin -c "insert into public.events (device_id, type, ts, data, username, company_id) values ('$DEV','app_usage',$OLD_TS,'{\"app_name\":\"Old\"}','spike-user','$CID')" >/dev/null
OBJ="$CID/$DEV/retention-$NOW.jpg"
printf '\xff\xd8\xff\xe0old' > "$T/old.jpg"
code -X POST "$E/storage/v1/object/screenshots/$OBJ" -H "authorization: Bearer $SERVICE_ROLE_KEY" -H 'content-type: image/jpeg' --data-binary @"$T/old.jpg" >/dev/null
psql_admin -c "insert into public.screenshots (device_id, image_url, ts, username, company_id, retention_until) values ('$DEV','$OBJ',$OLD_TS,'spike-user','$CID', now() - interval '1 day')" >/dev/null
check "retention: run succeeds" "$(code -X POST "$E/functions/v1/retention-run" -H "x-cron-secret: $CRON_SECRET"; jq -r .status "$T/body")" "200success"
check "retention: expired event deleted" "$(psql_admin -tAc "select count(*) from public.events where company_id='$CID' and ts=$OLD_TS")" 0
check "retention: expired screenshot row deleted" "$(psql_admin -tAc "select count(*) from public.screenshots where image_url='$OBJ'")" 0
check "retention: storage object deleted" "$(code "$E/storage/v1/object/screenshots/$OBJ" -H "authorization: Bearer $SERVICE_ROLE_KEY")" 400
check "retention: run recorded + audited once" "$(psql_admin -tAc "select (select status from public.retention_runs order by id desc limit 1)||'|'||(select count(*) from public.audit_events where action='screenshots.delete' and target_type='screenshots' and occurred_at > now() - interval '2 minutes')")" "success|0"
check "audit: chain still verifies after purge activity" "$(rpc verify_audit_chain '{}'; jq -r 'length' "$T/body")" "2000"

echo "roadmap smoke: $pass passed, $fail failed"; [[ $fail -eq 0 ]]
