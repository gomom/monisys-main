-- K6 (Kickidler gap analysis G14, G15, G16): scheduled report distribution (CSV by email),
-- system status and storage estimate. Rulings in tasks/k6-operations.md.
-- Forward-only and idempotent.

-- ---------------------------------------------------------------------------
-- 1. CSV helpers (formula-injection guard as in src/lib/export-csv.ts)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.csv_cell(_v text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN _v IS NULL THEN ''
    ELSE (SELECT CASE WHEN x ~ '[",\r\n]' THEN '"' || replace(x, '"', '""') || '"' ELSE x END
          FROM (SELECT CASE WHEN _v ~ '^[=+\-@\t\r]' THEN '''' || _v ELSE _v END AS x) s)
  END
$$;

CREATE OR REPLACE FUNCTION public.csv_line(_cells text[])
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT string_agg(public.csv_cell(c), ',' ORDER BY i) || E'\r\n'
  FROM unnest(_cells) WITH ORDINALITY AS t(c, i)
$$;

CREATE OR REPLACE FUNCTION public.hours_text(_seconds numeric)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$ SELECT to_char(round(COALESCE(_seconds, 0) / 3600.0, 2), 'FM999999990.00') $$;

-- ---------------------------------------------------------------------------
-- 2. Schedules and runs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.report_schedules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  report_type     text NOT NULL CHECK (report_type IN ('workforce', 'attendance', 'events')),
  frequency       text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  send_hour       smallint NOT NULL DEFAULT 7 CHECK (send_hour BETWEEN 0 AND 23),
  department_id   uuid REFERENCES public.departments(id) ON DELETE CASCADE,
  recipients      text[] NOT NULL CHECK (cardinality(recipients) BETWEEN 1 AND 20),
  enabled         boolean NOT NULL DEFAULT true,
  created_by      uuid DEFAULT auth.uid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.report_runs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  schedule_id     uuid NOT NULL REFERENCES public.report_schedules(id) ON DELETE CASCADE,
  period_from     date NOT NULL,
  period_to       date NOT NULL CHECK (period_to > period_from),
  period_key      text NOT NULL CHECK (length(period_key) <= 64),
  manual          boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_at      timestamptz,
  sent_at         timestamptz,
  row_count       integer,
  truncated       boolean,
  last_error      text CHECK (last_error IS NULL OR length(last_error) <= 300),
  created_by      uuid DEFAULT auth.uid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (schedule_id, period_key)
);
CREATE INDEX IF NOT EXISTS report_runs_due_idx ON public.report_runs (next_attempt_at) WHERE status IN ('pending', 'sending');

CREATE OR REPLACE FUNCTION public.report_schedules_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE r text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'A schedule cannot move to another company' USING ERRCODE = '22023';
  END IF;
  NEW.name := btrim(NEW.name);
  NEW.recipients := ARRAY(SELECT DISTINCT lower(btrim(x)) FROM unnest(NEW.recipients) x WHERE btrim(x) <> '' ORDER BY 1);
  IF cardinality(NEW.recipients) = 0 THEN
    RAISE EXCEPTION 'At least one recipient is required' USING ERRCODE = '22023';
  END IF;
  FOREACH r IN ARRAY NEW.recipients LOOP
    IF length(r) > 254 OR r !~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$' THEN
      RAISE EXCEPTION 'Invalid email address: %', left(r, 60) USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF NEW.department_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.departments d WHERE d.id = NEW.department_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Department must belong to the same company' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.report_schedules_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS report_schedules_guard ON public.report_schedules;
CREATE TRIGGER report_schedules_guard BEFORE INSERT OR UPDATE ON public.report_schedules
  FOR EACH ROW EXECUTE FUNCTION public.report_schedules_guard();

ALTER TABLE public.report_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.report_schedules, public.report_runs FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.report_runs FROM authenticated;
DROP POLICY IF EXISTS "Admins manage report_schedules" ON public.report_schedules;
CREATE POLICY "Admins manage report_schedules" ON public.report_schedules FOR ALL TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));
DROP POLICY IF EXISTS "Admins read report_runs" ON public.report_runs;
CREATE POLICY "Admins read report_runs" ON public.report_runs FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));
DROP TRIGGER IF EXISTS audit_row_change ON public.report_schedules;
CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.report_schedules
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();
DROP TRIGGER IF EXISTS set_updated_at ON public.report_schedules;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.report_schedules FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- The latest complete period for a frequency, in the company's local calendar.
CREATE OR REPLACE FUNCTION public.report_period(_frequency text, _today date, _week_start smallint,
  OUT period_from date, OUT period_to date, OUT period_key text)
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT f, t, left(_frequency, 1) || ':' || f
  FROM (SELECT CASE _frequency
                 WHEN 'daily' THEN _today - 1
                 WHEN 'weekly' THEN _today - ((extract(dow FROM _today)::int - _week_start + 7) % 7) - 7
                 ELSE (date_trunc('month', _today) - interval '1 month')::date END AS f,
               CASE _frequency
                 WHEN 'daily' THEN _today
                 WHEN 'weekly' THEN _today - ((extract(dow FROM _today)::int - _week_start + 7) % 7)
                 ELSE date_trunc('month', _today)::date END AS t) x
$$;

-- Job (pg_cron, every 15 minutes): one run per enabled schedule and period, once the local send
-- hour has passed. The unique (schedule, period) key makes it idempotent.
CREATE OR REPLACE FUNCTION public.queue_due_reports()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_n int;
BEGIN
  INSERT INTO public.report_runs (company_id, schedule_id, period_from, period_to, period_key, created_by)
  SELECT s.company_id, s.id, p.period_from, p.period_to, p.period_key, NULL
  FROM public.report_schedules s
  JOIN public.companies c ON c.id = s.company_id
  CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE COALESCE(c.timezone, 'UTC')) AS lt) l
  CROSS JOIN LATERAL public.report_period(s.frequency, l.lt::date, c.week_start) p
  WHERE s.enabled AND extract(hour FROM l.lt) >= s.send_hour
  ON CONFLICT (schedule_id, period_key) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.queue_due_reports() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.queue_due_reports() TO service_role;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('report-schedules', '*/15 * * * *', 'SELECT public.queue_due_reports()');
  END IF;
END $$;

-- "Send now": the latest complete period, delivered by the next notify-run (within a minute).
CREATE OR REPLACE FUNCTION public.send_report_now(_schedule_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_id bigint;
BEGIN
  IF v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.report_runs (company_id, schedule_id, period_from, period_to, period_key, manual)
  SELECT s.company_id, s.id, p.period_from, p.period_to, 'n:' || p.period_key || ':' || extract(epoch FROM clock_timestamp())::bigint, true
  FROM public.report_schedules s
  JOIN public.companies c ON c.id = s.company_id
  CROSS JOIN LATERAL public.report_period(s.frequency, (now() AT TIME ZONE COALESCE(c.timezone, 'UTC'))::date, c.week_start) p
  WHERE s.id = _schedule_id AND s.company_id = v_company
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Schedule not found' USING ERRCODE = '22023';
  END IF;
  RETURN v_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.send_report_now(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_report_now(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Report content (service role; no caller scope: company-wide or the schedule's department)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.report_csv(_run_id bigint, _max_rows integer DEFAULT 5000,
  OUT filename text, OUT content text, OUT row_count integer, OUT truncated boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET work_mem = '64MB'
AS $$
DECLARE
  r   record;
  v_tz text;
  v_depts uuid[];
  v_max int := LEAST(GREATEST(COALESCE(_max_rows, 5000), 1), 5000);
  v_header text;
  v_body text;
  v_total int;
BEGIN
  SELECT rr.*, s.report_type, s.name AS schedule_name, s.department_id, c.name AS company_name, c.timezone
  INTO r
  FROM public.report_runs rr
  JOIN public.report_schedules s ON s.id = rr.schedule_id
  JOIN public.companies c ON c.id = rr.company_id
  WHERE rr.id = _run_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Report run not found' USING ERRCODE = '22023';
  END IF;
  v_tz := COALESCE(r.timezone, 'UTC');
  IF r.department_id IS NOT NULL THEN
    WITH RECURSIVE sub AS (
      SELECT r.department_id AS id
      UNION SELECT d.id FROM public.departments d JOIN sub ON d.parent_id = sub.id
    ) SELECT array_agg(id) INTO v_depts FROM sub;
  END IF;

  IF r.report_type = 'workforce' THEN
    v_header := public.csv_line(ARRAY['employee', 'department', 'active_hours', 'productive_hours', 'neutral_hours',
                  'unproductive_hours', 'undefined_hours', 'idle_hours', 'productive_share_pct']);
    WITH sm AS (SELECT * FROM public.scoped_subjects(r.company_id, NULL, v_depts, NULL)),
    agg AS (
      SELECT sm.employee_id, max(sm.full_name) AS name, max(sm.department_id::text)::uuid AS dept,
             sum(d.active_seconds) AS act, sum(d.idle_seconds) AS idl,
             COALESCE(sum(d.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) = 'productive'), 0) AS prod,
             COALESCE(sum(d.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) = 'neutral'), 0) AS neut,
             COALESCE(sum(d.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) = 'unproductive'), 0) AS unprod,
             COALESCE(sum(d.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) IS NULL), 0) AS undef
      FROM public.activity_daily d
      JOIN sm ON sm.sid = d.subject_id
      JOIN public.activity_items i ON i.id = d.item_id
      LEFT JOIN public.department_category_ratings dr ON dr.department_id = sm.department_id AND dr.category_key = i.category
      LEFT JOIN public.activity_categories ac ON ac.company_id = r.company_id AND ac.key = i.category
      WHERE d.company_id = r.company_id AND d.day >= r.period_from AND d.day < r.period_to
      GROUP BY sm.employee_id
    ), lines AS (
      SELECT a.name, public.csv_line(ARRAY[a.name, COALESCE(dp.name, ''), public.hours_text(a.act), public.hours_text(a.prod),
               public.hours_text(a.neut), public.hours_text(a.unprod), public.hours_text(a.undef), public.hours_text(a.idl),
               CASE WHEN a.act > 0 THEN to_char(round(100.0 * a.prod / a.act, 1), 'FM990.0') ELSE '' END]) AS l
      FROM agg a LEFT JOIN public.departments dp ON dp.id = a.dept
    )
    SELECT (SELECT count(*) FROM lines), (SELECT string_agg(l, '' ORDER BY name) FROM (SELECT * FROM lines ORDER BY name LIMIT v_max) x)
    INTO v_total, v_body;

  ELSIF r.report_type = 'attendance' THEN
    v_header := public.csv_line(ARRAY['employee', 'department', 'workdays', 'present_days', 'late_starts', 'late_minutes',
                  'early_departures', 'early_minutes', 'absences', 'time_off_days', 'avg_first_activity', 'avg_last_activity',
                  'at_work_hours', 'active_hours', 'offline_hours']);
    WITH a AS (
      SELECT * FROM public.attendance_days_core(r.company_id, NULL, v_depts, r.period_from, r.period_to, NULL, true)
    ), g AS (
      SELECT a.employee_id, max(a.employee_name) AS name, max(a.department_id::text)::uuid AS dept,
             count(*) FILTER (WHERE a.day_type = 'workday') AS workdays,
             count(*) FILTER (WHERE a.first_activity IS NOT NULL OR a.offline_seconds > 0) AS present,
             count(a.late_seconds) AS late_n, COALESCE(sum(a.late_seconds), 0) AS late_s,
             count(a.early_seconds) AS early_n, COALESCE(sum(a.early_seconds), 0) AS early_s,
             count(*) FILTER (WHERE a.absent) AS absences,
             count(*) FILTER (WHERE a.day_type = 'time_off') AS time_off,
             avg(extract(epoch FROM (a.first_activity AT TIME ZONE a.timezone)::time)) AS first_s,
             avg(extract(epoch FROM (a.last_activity AT TIME ZONE a.timezone)::time)
                 + CASE WHEN (a.last_activity AT TIME ZONE a.timezone)::time < (a.first_activity AT TIME ZONE a.timezone)::time THEN 86400 ELSE 0 END) AS last_s,
             COALESCE(sum(a.at_work_seconds), 0) AS at_work, sum(a.active_seconds) AS act, sum(a.offline_seconds) AS offline
      FROM a GROUP BY a.employee_id
    ), lines AS (
      SELECT g.name, public.csv_line(ARRAY[g.name, COALESCE(dp.name, ''), g.workdays::text, g.present::text, g.late_n::text,
               round(g.late_s / 60.0)::text, g.early_n::text, round(g.early_s / 60.0)::text, g.absences::text, g.time_off::text,
               CASE WHEN g.first_s IS NULL THEN '' ELSE to_char(make_interval(secs => round(g.first_s)::int % 86400), 'HH24:MI') END,
               CASE WHEN g.last_s IS NULL THEN '' ELSE to_char(make_interval(secs => round(g.last_s)::int % 86400), 'HH24:MI') END,
               public.hours_text(g.at_work), public.hours_text(g.act), public.hours_text(g.offline)]) AS l
      FROM g LEFT JOIN public.departments dp ON dp.id = g.dept
    )
    SELECT (SELECT count(*) FROM lines), (SELECT string_agg(l, '' ORDER BY name) FROM (SELECT * FROM lines ORDER BY name LIMIT v_max) x)
    INTO v_total, v_body;

  ELSE
    v_header := public.csv_line(ARRAY['time (' || v_tz || ')', 'employee', 'department', 'rule', 'type', 'severity', 'minutes', 'detail']);
    WITH ev AS (
      SELECT a.occurred_at, e.full_name, dp.name AS dept, ru.name AS rule, ru.type, ru.severity, a.details
      FROM public.activity_events a
      JOIN public.employees e ON e.id = a.employee_id
      JOIN public.event_rules ru ON ru.id = a.rule_id
      LEFT JOIN public.departments dp ON dp.id = e.department_id
      WHERE a.company_id = r.company_id
        AND a.occurred_at >= (r.period_from::timestamp AT TIME ZONE v_tz) AND a.occurred_at < (r.period_to::timestamp AT TIME ZONE v_tz)
        AND (v_depts IS NULL OR e.department_id = ANY (v_depts))
    ), lines AS (
      SELECT ev.occurred_at AS t, public.csv_line(ARRAY[to_char(ev.occurred_at AT TIME ZONE v_tz, 'YYYY-MM-DD HH24:MI'), ev.full_name,
               COALESCE(ev.dept, ''), ev.rule, ev.type, ev.severity, COALESCE(ev.details ->> 'minutes', ''),
               concat_ws(' ', ev.details ->> 'category', ev.details ->> 'app', ev.details ->> 'domain', ev.details ->> 'keyword')]) AS l
      FROM ev
    )
    SELECT (SELECT count(*) FROM lines), (SELECT string_agg(l, '' ORDER BY t) FROM (SELECT * FROM lines ORDER BY t LIMIT v_max) x)
    INTO v_total, v_body;
  END IF;

  row_count := LEAST(COALESCE(v_total, 0), v_max);
  truncated := COALESCE(v_total, 0) > v_max;
  -- UTF-8 BOM so spreadsheet programs read Arabic and other non-Latin names correctly.
  content := chr(65279) || v_header || COALESCE(v_body, '');
  filename := left(regexp_replace(lower(r.report_type || '-' || r.period_from || '-to-' || (r.period_to - 1)), '[^a-z0-9._-]+', '-', 'g'), 100) || '.csv';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.report_csv(bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_csv(bigint, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Delivery queue for notify-run (service role)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_report_runs(_limit integer DEFAULT 10)
RETURNS TABLE (run_id bigint, company_name text, timezone text, schedule_name text, report_type text, frequency text,
               period_from date, period_to date, recipients text[], filename text, content text, row_count integer, truncated boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE v_id bigint;
BEGIN
  FOR v_id IN
    WITH due AS (
      SELECT rr.id FROM public.report_runs rr
      JOIN public.report_schedules s ON s.id = rr.schedule_id
      WHERE (s.enabled OR rr.manual)
        AND ((rr.status = 'pending' AND rr.next_attempt_at <= now())
             OR (rr.status = 'sending' AND rr.claimed_at < now() - interval '10 minutes'))
      ORDER BY rr.next_attempt_at, rr.id
      LIMIT LEAST(GREATEST(COALESCE(_limit, 10), 1), 50)
      FOR UPDATE OF rr SKIP LOCKED
    )
    UPDATE public.report_runs rr SET status = 'sending', claimed_at = now() FROM due WHERE rr.id = due.id RETURNING rr.id
  LOOP
    BEGIN
      RETURN QUERY
      SELECT rr.id, c.name, c.timezone, s.name, s.report_type, s.frequency, rr.period_from, rr.period_to, s.recipients,
             x.filename, x.content, x.row_count, x.truncated
      FROM public.report_runs rr
      JOIN public.report_schedules s ON s.id = rr.schedule_id
      JOIN public.companies c ON c.id = rr.company_id
      CROSS JOIN LATERAL public.report_csv(rr.id) x
      WHERE rr.id = v_id;
    EXCEPTION WHEN OTHERS THEN
      -- A report that cannot be built is a failed attempt (retried with backoff), not a stuck run.
      UPDATE public.report_runs SET status = CASE WHEN attempts + 1 >= 6 THEN 'failed' ELSE 'pending' END,
             attempts = attempts + 1, next_attempt_at = now() + make_interval(mins => power(2, LEAST(attempts, 10))::int),
             last_error = left('build failed: ' || SQLERRM, 300)
      WHERE id = v_id;
    END;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.claim_report_runs(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_report_runs(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_report_run(_run_id bigint, _ok boolean, _error text DEFAULT NULL,
  _row_count integer DEFAULT NULL, _truncated boolean DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE rr public.report_runs%ROWTYPE;
BEGIN
  IF _run_id IS NULL OR _ok IS NULL THEN
    RAISE EXCEPTION 'run and outcome are required' USING ERRCODE = '22023';
  END IF;
  IF _ok THEN
    UPDATE public.report_runs SET status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = NULL,
           row_count = _row_count, truncated = _truncated
    WHERE id = _run_id AND status = 'sending' RETURNING * INTO rr;
    IF FOUND THEN
      PERFORM public._audit_insert(rr.company_id, NULL, 'service', 'report.delivered', 'report_schedules', rr.schedule_id::text,
        'success', NULL, jsonb_strip_nulls(jsonb_build_object('run_id', rr.id, 'period_from', rr.period_from, 'period_to', rr.period_to,
          'rows', _row_count, 'truncated', _truncated, 'manual', rr.manual,
          'recipients', (SELECT cardinality(s.recipients) FROM public.report_schedules s WHERE s.id = rr.schedule_id))));
    END IF;
  ELSE
    UPDATE public.report_runs
       SET attempts = attempts + 1, status = CASE WHEN attempts + 1 >= 6 THEN 'failed' ELSE 'pending' END,
           next_attempt_at = now() + make_interval(mins => power(2, LEAST(attempts, 10))::int),
           last_error = left(COALESCE(_error, 'unknown error'), 300)
     WHERE id = _run_id AND status = 'sending' RETURNING * INTO rr;
  END IF;
  RETURN FOUND;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.complete_report_run(bigint, boolean, text, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_report_run(bigint, boolean, text, integer, boolean) TO service_role;

-- Retention: report runs follow the Alerts retention, like notification deliveries.
CREATE OR REPLACE FUNCTION public.purge_report_runs()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH d AS (
    DELETE FROM public.report_runs rr
    WHERE rr.status IN ('sent', 'failed') AND rr.created_at < now() - make_interval(days => public.retention_days_for(rr.company_id, 'alerts'))
    RETURNING 1)
  SELECT count(*)::int FROM d
$$;
REVOKE EXECUTE ON FUNCTION public.purge_report_runs() FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('report-runs-retention', '23 3 * * *', 'SELECT public.purge_report_runs()');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. System status (company admins; database size for platform admins only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.system_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_platform boolean := public.is_platform_admin();
  v_result jsonb;
BEGIN
  IF v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'generated_at', now(),
    'agents', (SELECT jsonb_build_object(
        'total', count(*),
        'online', count(*) FILTER (WHERE d.last_seen >= now() - interval '3 minutes'),
        'offline_today', count(*) FILTER (WHERE d.last_seen < now() - interval '3 minutes' AND d.last_seen >= now() - interval '24 hours'),
        'silent_over_7_days', count(*) FILTER (WHERE d.last_seen IS NULL OR d.last_seen < now() - interval '7 days'),
        'last_check_in', max(d.last_seen),
        'versions', COALESCE((SELECT jsonb_object_agg(COALESCE(v.agent_version, 'unknown'), v.n) FROM (
            SELECT d2.agent_version, count(*) AS n FROM public.devices d2 WHERE d2.company_id = v_company GROUP BY 1) v), '{}'::jsonb))
      FROM public.devices d WHERE d.company_id = v_company),
    'rollups', (SELECT jsonb_build_object('watermark', s.watermark, 'last_run_at', s.last_run_at,
        'lag_seconds', extract(epoch FROM now() - s.watermark)::int,
        'errors', COALESCE(jsonb_array_length(s.last_result -> 'errors'), 0))
      FROM public.activity_rollup_state s WHERE s.id = 1),
    'jobs', COALESCE((SELECT jsonb_agg(x ORDER BY x.name) FROM (
        SELECT j.jobname AS name, j.schedule, j.active, last.status, last.start_time AS last_run_at,
               left(last.return_message, 200) AS message,
               (SELECT count(*) FROM cron.job_run_details f WHERE f.jobid = j.jobid AND f.status = 'failed'
                  AND f.start_time > now() - interval '24 hours') AS failures_24h
        FROM cron.job j
        LEFT JOIN LATERAL (SELECT r.status, r.start_time, r.return_message FROM cron.job_run_details r
                           WHERE r.jobid = j.jobid ORDER BY r.runid DESC LIMIT 1) last ON true) x), '[]'::jsonb),
    'retention', (SELECT jsonb_build_object('status', r.status, 'started_at', r.started_at, 'finished_at', r.finished_at,
        'errors', cardinality(r.errors)) FROM public.retention_runs r ORDER BY r.id DESC LIMIT 1),
    'event_rules', (SELECT jsonb_build_object('enabled', count(*) FILTER (WHERE enabled),
        'with_errors', count(*) FILTER (WHERE enabled AND last_error IS NOT NULL), 'last_run_at', max(last_run_at))
      FROM public.event_rules WHERE company_id = v_company),
    'notifications', (SELECT jsonb_build_object(
        'pending', count(*) FILTER (WHERE status IN ('pending', 'sending')),
        'failed_24h', count(*) FILTER (WHERE status = 'failed' AND created_at > now() - interval '24 hours'),
        'sent_24h', count(*) FILTER (WHERE status = 'sent' AND sent_at > now() - interval '24 hours'),
        'oldest_pending', min(created_at) FILTER (WHERE status IN ('pending', 'sending')))
      FROM public.notification_deliveries WHERE company_id = v_company),
    'reports', (SELECT jsonb_build_object(
        'schedules', (SELECT count(*) FROM public.report_schedules s WHERE s.company_id = v_company AND s.enabled),
        'pending', count(*) FILTER (WHERE status IN ('pending', 'sending')),
        'failed_7d', count(*) FILTER (WHERE status = 'failed' AND created_at > now() - interval '7 days'),
        'sent_7d', count(*) FILTER (WHERE status = 'sent' AND sent_at > now() - interval '7 days'))
      FROM public.report_runs WHERE company_id = v_company),
    'screenshots', (SELECT jsonb_build_object('objects', count(*), 'bytes', COALESCE(sum((o.metadata ->> 'size')::bigint), 0))
      FROM storage.objects o WHERE o.bucket_id = 'screenshots' AND o.name LIKE v_company::text || '/%'),
    'license', (SELECT jsonb_build_object('plan', l.plan, 'status', l.status, 'expires_at', l.expires_at, 'trial_ends_at', l.trial_ends_at,
        'valid', public.company_license_valid(v_company)) FROM public.licenses l WHERE l.company_id = v_company),
    'database', CASE WHEN v_platform THEN jsonb_build_object('size_bytes', pg_database_size(current_database()),
        'version', current_setting('server_version')) END
  ) INTO v_result;
  RETURN v_result;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.system_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.system_status() TO authenticated;

-- Storage estimate per data type: now, per day (last 7 days), retention, projected steady state.
-- Row tables report rows and an estimated size (table size x this company's share of rows).
CREATE OR REPLACE FUNCTION public.storage_estimate()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_out jsonb := '[]'::jsonb;
  v_rows bigint; v_week bigint; v_all bigint; v_size bigint; v_days int; v_bytes numeric;
  t record;
BEGIN
  IF v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  FOR t IN SELECT * FROM (VALUES
      -- recent: a predicate for "the last 7 days" that can use the table's time index.
      ('events', 'public.events', 'ts >= extract(epoch FROM now() - interval ''7 days'')::bigint', 'events'),
      ('activity_rollups', 'public.activity_hourly', 'hour >= now() - interval ''7 days''', 'activity_rollups'),
      ('audit_events', 'public.audit_events', 'occurred_at >= now() - interval ''7 days''', 'audit_events'),
      ('sessions', 'public.sessions', 'login_time >= now() - interval ''7 days''', 'sessions'),
      ('alerts', 'public.alerts', 'ts >= extract(epoch FROM now() - interval ''7 days'')::bigint', 'alerts')) v(kind, tbl, recent, retention_type) LOOP
    IF to_regclass(t.tbl) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('SELECT count(*), count(*) FILTER (WHERE %s) FROM %s WHERE company_id = $1', t.recent, t.tbl)
      INTO v_rows, v_week USING v_company;
    -- Whole-table row count from planner statistics (exact count would scan every company's rows).
    SELECT GREATEST(c.reltuples, 0)::bigint INTO v_all FROM pg_class c WHERE c.oid = t.tbl::regclass;
    v_all := GREATEST(v_all, v_rows);
    v_size := pg_total_relation_size(t.tbl::regclass);
    v_days := public.retention_days_for(v_company, t.retention_type);
    v_bytes := CASE WHEN v_all > 0 THEN v_size::numeric / v_all ELSE 0 END;
    v_out := v_out || jsonb_build_object('kind', t.kind, 'rows', v_rows, 'bytes', round(v_rows * v_bytes),
      'per_day', round(v_week / 7.0, 1), 'bytes_per_day', round(v_week / 7.0 * v_bytes), 'retention_days', v_days,
      'projected_rows', round(v_week / 7.0 * v_days), 'projected_bytes', round(v_week / 7.0 * v_days * v_bytes));
  END LOOP;
  SELECT count(*), COALESCE(sum((o.metadata ->> 'size')::bigint), 0),
         COALESCE(sum((o.metadata ->> 'size')::bigint) FILTER (WHERE o.created_at >= now() - interval '7 days'), 0)
  INTO v_rows, v_size, v_week
  FROM storage.objects o WHERE o.bucket_id = 'screenshots' AND o.name LIKE v_company::text || '/%';
  v_days := public.retention_days_for(v_company, 'screenshots');
  v_out := v_out || jsonb_build_object('kind', 'screenshots', 'rows', v_rows, 'bytes', v_size, 'per_day', NULL,
    'bytes_per_day', round(v_week / 7.0), 'retention_days', v_days, 'projected_rows', NULL, 'projected_bytes', round(v_week / 7.0 * v_days));
  RETURN jsonb_build_object('generated_at', now(), 'items', v_out);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.storage_estimate() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.storage_estimate() TO authenticated;
