#!/usr/bin/env bash
# A session ends at its last activity, whoever closes it (20261226120000). One transaction, always
# rolled back: it leaves nothing behind and works before and after the migration. Test stack only.
. "$(dirname "$0")/env.sh"
MIG="$(cd "$(dirname "$0")/../../.." && pwd)/supabase/migrations/20261226120000_session_end_at_last_activity.sql"
out=$({ cat <<'SQL'
BEGIN;
DROP TRIGGER IF EXISTS end_session_at_last_activity ON public.sessions;
CREATE TEMP TABLE ctx AS SELECT c.id AS company, p.user_id AS admin FROM public.companies c
  JOIN public.profiles p ON p.company_id = c.id AND p.status = 'approved'
  JOIN public.user_roles r ON r.user_id = p.user_id AND r.company_id = c.id AND r.role = 'admin' LIMIT 1;
GRANT SELECT ON ctx TO authenticated;
CREATE TEMP TABLE before AS SELECT id, logout_time FROM public.sessions;
CREATE FUNCTION pg_temp.add(_dev text, _status text, _login interval, _last interval, _logout interval) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.sessions (device_id, company_id, status, login_time, last_activity, logout_time)
  SELECT _dev, company, _status, now() - _login, now() - _last, now() - _logout FROM ctx $$;
CREATE FUNCTION pg_temp.len(_dev text) RETURNS text LANGUAGE sql AS $$
  SELECT coalesce((logout_time - login_time)::text, 'open') FROM public.sessions WHERE device_id = _dev $$;
CREATE FUNCTION pg_temp.chk(_name text, _got text, _want text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN _got IS NOT DISTINCT FROM _want THEN 'PASS  ' || _name ELSE 'FAIL  ' || _name || ' (got ' || coalesce(_got, 'null') || ', want ' || _want || ')' END $$;
SELECT pg_temp.add('se-old', 'logged_out', '13 days', '12 days 23 hours', '0');
SELECT pg_temp.add('se-right', 'logged_out', '3 hours', '1 hour', '2 hours');
SELECT pg_temp.add('se-noact', 'logged_out', '2 days', NULL, '0');
SELECT pg_temp.add('se-reconnect', 'idle', '13 days', '12 days 22 hours', NULL);
SELECT pg_temp.add('se-hand', 'idle', '5 hours', '2 hours', NULL);
SELECT pg_temp.add('se-touch', 'active', '1 hour', '10 minutes', NULL);
SQL
cat "$MIG" "$MIG"   # twice: safe to re-run
cat <<'SQL'
SELECT pg_temp.chk('old row corrected', pg_temp.len('se-old'), '01:00:00');
SELECT pg_temp.chk('row that already ended earlier is kept', pg_temp.len('se-right'), '01:00:00');
SELECT pg_temp.chk('no activity stored: zero, not two days', pg_temp.len('se-noact'), '00:00:00');
SELECT pg_temp.chk('open sessions stay open', pg_temp.len('se-reconnect'), 'open');
SELECT pg_temp.chk('no other column of existing rows is lost', (SELECT count(*)::text FROM before b LEFT JOIN public.sessions s USING (id) WHERE s.id IS NULL OR s.logout_time > b.logout_time OR (s.logout_time IS NULL) <> (b.logout_time IS NULL)), '0');
-- what agent-ingest sends when a device reconnects
SET LOCAL ROLE service_role;
UPDATE public.sessions SET status = 'logged_out', logout_time = now() WHERE device_id = 'se-reconnect' AND status IN ('active', 'idle');
RESET ROLE;
SELECT pg_temp.chk('reconnect ends the old session at its last activity', pg_temp.len('se-reconnect'), '02:00:00');
-- what the console sends for "end session"
SELECT set_config('request.jwt.claims', json_build_object('sub', admin, 'role', 'authenticated')::text, true) IS NULL FROM ctx;
SET LOCAL ROLE authenticated;
UPDATE public.sessions SET status = 'logged_out', logout_time = now() WHERE device_id = 'se-hand';
RESET ROLE;
SELECT pg_temp.chk('ending by hand does the same, through RLS', pg_temp.len('se-hand'), '03:00:00');
SELECT public.touch_agent_session(id, 'active', NULL, 0) FROM public.sessions WHERE device_id IN ('se-touch', 'se-hand');
SELECT pg_temp.chk('a live session stays open', pg_temp.len('se-touch'), 'open');
SELECT pg_temp.chk('a reused session opens again', pg_temp.len('se-hand'), 'open');
SELECT pg_temp.chk('users cannot call the trigger function', has_function_privilege('authenticated', 'public.end_session_at_last_activity()', 'execute')::text, 'false');
ROLLBACK;
SQL
} | psql_admin -tA 2>&1) || { echo "$out"; echo "stopped by an error"; exit 1; }
grep -E '^(PASS|FAIL)' <<<"$out" || true
p=$(grep -c '^PASS' <<<"$out" || true); f=$(grep -c '^FAIL' <<<"$out" || true)
echo "$p passed, $f failed"; [[ "$f" == 0 && "$p" == 10 ]] || { echo "$out" | tail -20; exit 1; }
