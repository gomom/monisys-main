-- K4 (Kickidler gap analysis G9): the event rule evaluator. Rulings in tasks/k4-events.md.
-- Forward-only and idempotent.

-- ---------------------------------------------------------------------------
-- 1. Attendance computation shared by the public RPC (with access checks) and the evaluator.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.attendance_days_core(
  _company uuid, _scope uuid[], _depts uuid[], _from date, _to date, _employee_ids uuid[], _with_totals boolean)
RETURNS TABLE (
  employee_id uuid, employee_name text, department_id uuid, day date, timezone text,
  schedule_id uuid, schedule_name text, day_type text, time_off_kind text, calendar_name text,
  scheduled_start timestamptz, scheduled_end timestamptz, scheduled_seconds integer,
  first_activity timestamptz, last_activity timestamptz, at_work_seconds integer,
  active_seconds bigint, idle_seconds bigint, productive_seconds bigint, neutral_seconds bigint,
  unproductive_seconds bigint, offline_seconds bigint,
  late_seconds integer, early_seconds integer, absent boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET work_mem = '64MB'
AS $$
#variable_conflict use_column
DECLARE
  v_company uuid := _company;
  v_scope   uuid[] := _scope;
  v_ctz     text;
  v_ds      smallint;
  v_depts   uuid[];
  v_lo      timestamptz;
  v_hi      timestamptz;
BEGIN
  IF _from IS NULL OR _to IS NULL OR _to <= _from THEN
    RAISE EXCEPTION 'A valid date range is required' USING ERRCODE = '22023';
  END IF;
  IF _to - _from > 93 THEN
    RAISE EXCEPTION 'Date range must not exceed 93 days' USING ERRCODE = '22023';
  END IF;
  SELECT c.timezone, c.attendance_day_start INTO v_ctz, v_ds FROM public.companies c WHERE c.id = v_company;
  v_ctz := COALESCE(v_ctz, 'UTC');
  v_ds := COALESCE(v_ds, 0);
  v_depts := _depts;
  -- Widest instant range any employee time zone can map into (UTC-14 .. UTC+14).
  v_lo := (_from::timestamp + make_interval(hours => v_ds)) AT TIME ZONE 'UTC' - interval '15 hours';
  v_hi := (_to::timestamp + make_interval(hours => v_ds)) AT TIME ZONE 'UTC' + interval '15 hours';

  RETURN QUERY
  WITH emps AS (
    SELECT e.id, e.full_name, e.department_id, COALESCE(e.timezone, v_ctz) AS tz
    FROM public.employees e
    WHERE e.company_id = v_company
      AND (v_scope IS NULL OR e.department_id = ANY (v_scope))
      AND (v_depts IS NULL OR e.department_id = ANY (v_depts))
      AND (_employee_ids IS NULL OR e.id = ANY (_employee_ids))
  ),
  anc AS (
    -- Each employee's department and its ancestors, nearest first.
    WITH RECURSIVE up AS (
      SELECT em.id AS emp, d.id AS dept, d.parent_id, 0 AS depth
      FROM emps em JOIN public.departments d ON d.id = em.department_id
      UNION ALL
      SELECT up.emp, d.id, d.parent_id, up.depth + 1
      FROM up JOIN public.departments d ON d.id = up.parent_id
      WHERE up.depth < 8
    )
    SELECT emp, dept, depth FROM up
  ),
  ed AS (
    SELECT em.id AS emp, em.full_name, em.department_id, em.tz, g::date AS d
    FROM emps em CROSS JOIN generate_series(_from, _to - 1, interval '1 day') g
  ),
  sch AS (
    SELECT ed.*, s.id AS sid, s.name AS sname, s.workdays, s.start_time, s.end_time, s.breaks,
           s.late_tolerance_min, s.early_tolerance_min,
           cal.kind AS cal_kind, cal.name AS cal_name, cal.end_time AS cal_end,
           toff.kind AS toff_kind
    FROM ed
    LEFT JOIN LATERAL (
      SELECT ws.* FROM public.work_schedules ws
      WHERE ws.id = COALESCE(
        (SELECT a.schedule_id FROM public.work_schedule_assignments a
          WHERE a.company_id = v_company AND a.target_type = 'employee' AND a.target_id = ed.emp
            AND ed.d >= a.valid_from AND (a.valid_to IS NULL OR ed.d <= a.valid_to) LIMIT 1),
        (SELECT a.schedule_id FROM anc JOIN public.work_schedule_assignments a
            ON a.company_id = v_company AND a.target_type = 'department' AND a.target_id = anc.dept
           AND ed.d >= a.valid_from AND (a.valid_to IS NULL OR ed.d <= a.valid_to)
          WHERE anc.emp = ed.emp ORDER BY anc.depth LIMIT 1),
        (SELECT ws2.id FROM public.work_schedules ws2 WHERE ws2.company_id = v_company AND ws2.is_default))
    ) s ON true
    LEFT JOIN public.work_calendar_days cal ON cal.company_id = v_company AND cal.day = ed.d
    LEFT JOIN LATERAL (
      SELECT t.kind FROM public.employee_time_off t
      WHERE t.employee_id = ed.emp AND ed.d BETWEEN t.start_date AND t.end_date
      ORDER BY t.created_at LIMIT 1) toff ON true
  ),
  win AS (
    SELECT sch.*,
           (sch.d::timestamp + make_interval(hours => v_ds)) AT TIME ZONE sch.tz AS w_from,
           ((sch.d + 1)::timestamp + make_interval(hours => v_ds)) AT TIME ZONE sch.tz AS w_to,
           CASE WHEN sch.sid IS NULL THEN NULL
                ELSE (sch.d::timestamp + make_interval(hours => v_ds)
                      + make_interval(secs => public.seconds_after_day_start(sch.start_time, v_ds))) AT TIME ZONE sch.tz END AS s_start,
           CASE WHEN sch.sid IS NULL THEN NULL
                WHEN sch.cal_kind = 'short_day' AND public.seconds_after_day_start(sch.cal_end, v_ds) > public.seconds_after_day_start(sch.start_time, v_ds)
                  THEN (sch.d::timestamp + make_interval(hours => v_ds)
                        + make_interval(secs => public.seconds_after_day_start(sch.cal_end, v_ds))) AT TIME ZONE sch.tz
                ELSE (sch.d::timestamp + make_interval(hours => v_ds)
                      + make_interval(secs => public.seconds_after_day_start(sch.start_time, v_ds)
                                            + public.schedule_shift_seconds(sch.start_time, sch.end_time))) AT TIME ZONE sch.tz END AS s_end,
           CASE
             WHEN sch.sid IS NULL THEN 'no_schedule'
             WHEN sch.toff_kind IS NOT NULL THEN 'time_off'
             WHEN sch.cal_kind = 'holiday' THEN 'holiday'
             WHEN sch.cal_kind IN ('workday', 'short_day') THEN 'workday'
             WHEN extract(isodow FROM sch.d)::smallint = ANY (sch.workdays) THEN 'workday'
             ELSE 'weekend' END AS dtype
    FROM sch
  ),
  sm AS (
    SELECT s.id AS sid, COALESCE(iu.employee_id, idv.employee_id) AS emp
    FROM public.activity_subjects s
    LEFT JOIN public.employee_identities iu
      ON iu.company_id = v_company AND iu.kind = 'username' AND iu.value = s.username AND s.username <> ''
    LEFT JOIN public.employee_identities idv
      ON idv.company_id = v_company AND idv.kind = 'device' AND idv.value = lower(s.device_id)
    WHERE s.company_id = v_company AND COALESCE(iu.employee_id, idv.employee_id) IN (SELECT emps.id FROM emps)
  ),
  act AS (
    SELECT sm.emp, ((h.hour AT TIME ZONE em.tz) - make_interval(hours => v_ds))::date AS d,
           sum(h.active_seconds)::bigint AS act, sum(h.idle_seconds)::bigint AS idl,
           COALESCE(sum(h.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) = 'productive'), 0)::bigint AS prod,
           COALESCE(sum(h.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) = 'neutral'), 0)::bigint AS neut,
           COALESCE(sum(h.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) = 'unproductive'), 0)::bigint AS unprod
    FROM public.activity_hourly h
    JOIN public.activity_subjects s ON s.company_id = v_company AND s.device_id = h.device_id AND s.username = h.username
    JOIN sm ON sm.sid = s.id
    JOIN emps em ON em.id = sm.emp
    JOIN public.activity_items i ON i.id = h.item_id
    LEFT JOIN public.department_category_ratings dr ON dr.department_id = em.department_id AND dr.category_key = i.category
    LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = i.category
    WHERE _with_totals AND h.company_id = v_company AND h.hour >= v_lo AND h.hour < v_hi
    GROUP BY 1, 2
  ),
  bnd AS (
    SELECT sm.emp, ((b.hour AT TIME ZONE em.tz) - make_interval(hours => v_ds))::date AS d,
           min(b.first_active) AS first_a, max(b.last_active) AS last_a
    FROM public.activity_bounds b
    JOIN public.activity_subjects s ON s.company_id = v_company AND s.device_id = b.device_id AND s.username = b.username
    JOIN sm ON sm.sid = s.id
    JOIN emps em ON em.id = sm.emp
    WHERE b.company_id = v_company AND b.hour >= v_lo AND b.hour < v_hi
    GROUP BY 1, 2
  ),
  off AS (
    -- Approved offline activity clipped to each attendance day window it touches.
    SELECT w.emp, w.d, sum(extract(epoch FROM LEAST(o.end_at, w.w_to) - GREATEST(o.start_at, w.w_from)))::bigint AS secs,
           min(GREATEST(o.start_at, w.w_from)) AS first_o, max(LEAST(o.end_at, w.w_to)) AS last_o
    FROM win w
    JOIN public.offline_activities o
      ON o.employee_id = w.emp AND o.status = 'approved' AND o.start_at < w.w_to AND o.end_at > w.w_from
    GROUP BY 1, 2
  ),
  res AS (
    SELECT w.*, a.act, a.idl, a.prod, a.neut, a.unprod, o.secs AS off_secs,
           LEAST(bn.first_a, o.first_o) AS p_first, GREATEST(bn.last_a, o.last_o) AS p_last,
           bn.first_a, bn.last_a
    FROM win w
    LEFT JOIN act a ON a.emp = w.emp AND a.d = w.d
    LEFT JOIN bnd bn ON bn.emp = w.emp AND bn.d = w.d
    LEFT JOIN off o ON o.emp = w.emp AND o.d = w.d
  )
  SELECT r.emp, r.full_name, r.department_id, r.d, r.tz,
         r.sid, r.sname, r.dtype, r.toff_kind, r.cal_name,
         r.s_start, r.s_end,
         CASE WHEN r.sid IS NULL THEN NULL
              ELSE GREATEST(extract(epoch FROM r.s_end - r.s_start)::int - public.schedule_break_seconds(r.start_time, r.breaks), 0) END,
         r.first_a, r.last_a,
         CASE WHEN r.p_first IS NULL THEN NULL ELSE extract(epoch FROM r.p_last - r.p_first)::int END,
         COALESCE(r.act, 0), COALESCE(r.idl, 0), COALESCE(r.prod, 0), COALESCE(r.neut, 0), COALESCE(r.unprod, 0),
         COALESCE(r.off_secs, 0),
         CASE WHEN r.dtype = 'workday' AND r.p_first > r.s_start + make_interval(mins => r.late_tolerance_min)
              THEN extract(epoch FROM r.p_first - r.s_start)::int END,
         CASE WHEN r.dtype = 'workday' AND now() > r.s_end AND r.p_last < r.s_end - make_interval(mins => r.early_tolerance_min)
              THEN extract(epoch FROM r.s_end - r.p_last)::int END,
         (r.dtype = 'workday' AND r.p_first IS NULL AND now() > r.s_start + make_interval(mins => r.late_tolerance_min))
  FROM res r
  ORDER BY r.full_name, r.emp, r.d;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.attendance_days_core(uuid, uuid[], uuid[], date, date, uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_days_core(uuid, uuid[], uuid[], date, date, uuid[], boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.attendance_days(
  _from date, _to date, _department_id uuid DEFAULT NULL, _employee_ids uuid[] DEFAULT NULL,
  _with_totals boolean DEFAULT true)
RETURNS TABLE (
  employee_id uuid, employee_name text, department_id uuid, day date, timezone text,
  schedule_id uuid, schedule_name text, day_type text, time_off_kind text, calendar_name text,
  scheduled_start timestamptz, scheduled_end timestamptz, scheduled_seconds integer,
  first_activity timestamptz, last_activity timestamptz, at_work_seconds integer,
  active_seconds bigint, idle_seconds bigint, productive_seconds bigint, neutral_seconds bigint,
  unproductive_seconds bigint, offline_seconds bigint,
  late_seconds integer, early_seconds integer, absent boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.analytics_gate();
  v_scope   uuid[] := public.activity_scope_departments();
BEGIN
  IF COALESCE(cardinality(_employee_ids), 0) > 500 THEN
    RAISE EXCEPTION 'At most 500 employees per request' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY SELECT * FROM public.attendance_days_core(
    v_company, v_scope, public.analytics_department_filter(v_company, _department_id, v_scope),
    _from, _to, _employee_ids, _with_totals);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.attendance_days(date, date, uuid, uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attendance_days(date, date, uuid, uuid[], boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Rule targets: employees a rule applies to (whole company when it has no targets).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.event_rule_employees(_rule_id uuid)
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH r AS (SELECT id, company_id FROM public.event_rules WHERE id = _rule_id),
  t AS (SELECT * FROM public.event_rule_targets WHERE rule_id = _rule_id),
  depts AS (
    WITH RECURSIVE sub AS (
      SELECT t.target_id AS id FROM t WHERE t.target_type = 'department'
      UNION
      SELECT d.id FROM public.departments d JOIN sub ON d.parent_id = sub.id
    ) SELECT id FROM sub)
  SELECT COALESCE(array_agg(e.id), '{}') FROM public.employees e, r
  WHERE e.company_id = r.company_id AND e.status = 'active'
    AND (NOT EXISTS (SELECT 1 FROM t)
         OR e.id IN (SELECT t.target_id FROM t WHERE t.target_type = 'employee')
         OR e.department_id IN (SELECT id FROM depts))
$$;
REVOKE EXECUTE ON FUNCTION public.event_rule_employees(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.like_escape(_s text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$ SELECT replace(replace(replace(_s, '\', '\\'), '%', '\%'), '_', '\_') $$;

-- ---------------------------------------------------------------------------
-- 3. Evaluate one rule. Candidates go to a temporary table; the caller inserts them (deduplicated)
-- and queues deliveries. Returns the number of new events.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.evaluate_event_rule(_rule_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET work_mem = '64MB'
AS $$
DECLARE
  r        public.event_rules%ROWTYPE;
  v_emps   uuid[];
  v_ctz    text;
  v_ds     smallint;
  v_n      int := 0;
  v_mins   int;
  v_from   timestamptz;
  v_to     timestamptz;
  v_dfrom  date;
  v_dlast  date;
  v_pat    text;
BEGIN
  SELECT * INTO r FROM public.event_rules WHERE id = _rule_id FOR UPDATE;
  IF NOT FOUND OR NOT r.enabled THEN
    RETURN 0;
  END IF;
  SELECT c.timezone, c.attendance_day_start INTO v_ctz, v_ds FROM public.companies c WHERE c.id = r.company_id;
  v_ctz := COALESCE(v_ctz, 'UTC');
  v_ds := COALESCE(v_ds, 0);
  v_emps := public.event_rule_employees(r.id);
  v_mins := COALESCE((r.params ->> 'min_minutes')::int, (r.params ->> 'max_minutes')::int, 0);

  IF to_regclass('pg_temp.k4_candidates') IS NULL THEN
    CREATE TEMP TABLE k4_candidates (employee_id uuid, occurred_at timestamptz, period_key text, details jsonb) ON COMMIT DROP;
  END IF;
  DELETE FROM k4_candidates;

  IF cardinality(v_emps) = 0 THEN
    UPDATE public.event_rules SET last_run_at = now(), last_error = NULL WHERE id = r.id;
    RETURN 0;
  END IF;

  IF r.type IN ('unproductive_hour', 'category_hour', 'app_hour', 'site_visit') THEN
    -- Whole UTC hours that ended at least 10 minutes ago (rollups run every 5), at most 7 days back.
    v_from := to_timestamp(floor(extract(epoch FROM GREATEST(r.evaluated_until, now() - interval '7 days')) / 3600) * 3600);
    v_to := to_timestamp(floor(extract(epoch FROM now() - interval '10 minutes') / 3600) * 3600);
    IF v_to > v_from THEN
      v_pat := '%' || public.like_escape(lower(COALESCE(r.params ->> 'app', ''))) || '%';
      INSERT INTO k4_candidates
      SELECT x.emp, x.hour, 'h:' || extract(epoch FROM x.hour)::bigint, x.details
      FROM (
        SELECT sm.emp, h.hour,
               sum(h.active_seconds) FILTER (WHERE CASE r.type
                 WHEN 'unproductive_hour' THEN COALESCE(dr.rating, ac.rating) = 'unproductive'
                 WHEN 'category_hour' THEN i.category = r.params ->> 'category'
                 WHEN 'app_hour' THEN i.app LIKE v_pat ESCAPE '\'
                 ELSE public.text_matches('domain_suffix', r.params ->> 'domain', i.domain) END) AS secs,
               jsonb_strip_nulls(jsonb_build_object(
                 'category', r.params ->> 'category', 'app', r.params ->> 'app', 'domain', r.params ->> 'domain')) AS base
        FROM public.activity_hourly h
        JOIN public.activity_subjects s ON s.company_id = r.company_id AND s.device_id = h.device_id AND s.username = h.username
        JOIN LATERAL (
          SELECT COALESCE(
            (SELECT i2.employee_id FROM public.employee_identities i2 WHERE i2.company_id = r.company_id AND i2.kind = 'username' AND i2.value = s.username AND s.username <> ''),
            (SELECT i3.employee_id FROM public.employee_identities i3 WHERE i3.company_id = r.company_id AND i3.kind = 'device' AND i3.value = lower(s.device_id))) AS emp
        ) sm ON sm.emp = ANY (v_emps)
        JOIN public.employees e ON e.id = sm.emp
        JOIN public.activity_items i ON i.id = h.item_id
        LEFT JOIN public.department_category_ratings dr ON dr.department_id = e.department_id AND dr.category_key = i.category
        LEFT JOIN public.activity_categories ac ON ac.company_id = r.company_id AND ac.key = i.category
        WHERE h.company_id = r.company_id AND h.hour >= v_from AND h.hour < v_to
        GROUP BY sm.emp, h.hour
      ) y
      CROSS JOIN LATERAL (SELECT y.emp, y.hour, y.base || jsonb_build_object('minutes', round(y.secs / 60.0)) AS details) x
      WHERE y.secs IS NOT NULL AND (CASE WHEN r.type = 'site_visit' THEN y.secs > 0 ELSE y.secs >= v_mins * 60 END);
    END IF;
    UPDATE public.event_rules SET evaluated_until = GREATEST(evaluated_until, v_to) WHERE id = r.id AND v_to > v_from;

  ELSIF r.type IN ('inactivity', 'title_keyword') THEN
    -- Agent events by arrival time (late uploads are not missed), event time within 7 days.
    v_from := GREATEST(r.evaluated_until, now() - interval '7 days');
    v_to := now() - interval '1 minute';
    IF v_to > v_from THEN
      v_pat := '%' || public.like_escape(lower(COALESCE(r.params ->> 'keyword', ''))) || '%';
      INSERT INTO k4_candidates
      SELECT DISTINCT ON (emp, pk) emp, at, pk, details FROM (
        SELECT COALESCE(
                 (SELECT i2.employee_id FROM public.employee_identities i2 WHERE i2.company_id = r.company_id AND i2.kind = 'username' AND i2.value = lower(btrim(ev.username))),
                 (SELECT i3.employee_id FROM public.employee_identities i3 WHERE i3.company_id = r.company_id AND i3.kind = 'device' AND i3.value = lower(ev.device_id))) AS emp,
               CASE WHEN r.type = 'inactivity' THEN to_timestamp(ev.ts - public.jsonb_seconds(ev.data, 'idle_duration'))
                    ELSE to_timestamp(ev.ts) END AS at,
               CASE WHEN r.type = 'inactivity' THEN 'i:' || (ev.ts - public.jsonb_seconds(ev.data, 'idle_duration'))
                    ELSE 'k:' || (ev.ts / 3600 * 3600) END AS pk,
               CASE WHEN r.type = 'inactivity' THEN jsonb_build_object('minutes', round(public.jsonb_seconds(ev.data, 'idle_duration') / 60.0))
                    ELSE jsonb_strip_nulls(jsonb_build_object('keyword', r.params ->> 'keyword', 'app', lower(f.app))) END AS details
        FROM public.events ev
        CROSS JOIN LATERAL public.activity_fields(ev.type, ev.data) f
        WHERE ev.company_id = r.company_id
          AND ev.created_at > v_from AND ev.created_at <= v_to
          AND ev.ts >= extract(epoch FROM now() - interval '7 days')::bigint
          AND CASE WHEN r.type = 'inactivity'
                   THEN ev.type = 'idle' AND ev.data ->> 'state' = 'active'
                        AND public.jsonb_seconds(ev.data, 'idle_duration') >= v_mins * 60
                   ELSE ev.type IN ('app_usage', 'web_activity')
                        AND NOT (ev.data ? '_redacted' AND ev.data -> '_redacted' ? 'window_title')
                        AND lower(COALESCE(ev.data ->> 'title', ev.data ->> 'window_title', '')) LIKE v_pat ESCAPE '\' END
      ) c
      WHERE c.emp = ANY (v_emps)
      ORDER BY emp, pk, at;
    END IF;
    UPDATE public.event_rules SET evaluated_until = GREATEST(evaluated_until, v_to) WHERE id = r.id AND v_to > v_from;

  ELSE
    -- Day rules: attendance days completed at least 2 hours ago, at most 7 days back.
    v_dlast := ((now() - make_interval(hours => v_ds + 2)) AT TIME ZONE v_ctz)::date - 1;
    v_dfrom := GREATEST(r.evaluated_day + 1, v_dlast - 6);
    IF v_dfrom <= v_dlast THEN
      IF r.type IN ('category_day', 'app_day') THEN
        v_pat := '%' || public.like_escape(lower(COALESCE(r.params ->> 'app', ''))) || '%';
        INSERT INTO k4_candidates
        SELECT y.emp, (y.d::timestamp + make_interval(hours => v_ds)) AT TIME ZONE y.tz, 'd:' || y.d,
               jsonb_strip_nulls(jsonb_build_object('day', y.d, 'minutes', round(y.secs / 60.0),
                                                    'category', r.params ->> 'category', 'app', r.params ->> 'app'))
        FROM (
          SELECT sm.emp, COALESCE(e.timezone, v_ctz) AS tz,
                 ((h.hour AT TIME ZONE COALESCE(e.timezone, v_ctz)) - make_interval(hours => v_ds))::date AS d,
                 sum(h.active_seconds) FILTER (WHERE CASE WHEN r.type = 'category_day' THEN i.category = r.params ->> 'category'
                                                          ELSE i.app LIKE v_pat ESCAPE '\' END) AS secs
          FROM public.activity_hourly h
          JOIN public.activity_subjects s ON s.company_id = r.company_id AND s.device_id = h.device_id AND s.username = h.username
          JOIN LATERAL (
            SELECT COALESCE(
              (SELECT i2.employee_id FROM public.employee_identities i2 WHERE i2.company_id = r.company_id AND i2.kind = 'username' AND i2.value = s.username AND s.username <> ''),
              (SELECT i3.employee_id FROM public.employee_identities i3 WHERE i3.company_id = r.company_id AND i3.kind = 'device' AND i3.value = lower(s.device_id))) AS emp
          ) sm ON sm.emp = ANY (v_emps)
          JOIN public.employees e ON e.id = sm.emp
          JOIN public.activity_items i ON i.id = h.item_id
          WHERE h.company_id = r.company_id
            AND h.hour >= (v_dfrom::timestamp AT TIME ZONE 'UTC') - interval '15 hours'
            AND h.hour < ((v_dlast + 1)::timestamp AT TIME ZONE 'UTC') + interval '15 hours' + make_interval(hours => v_ds)
          GROUP BY 1, 2, 3
        ) y
        WHERE y.d BETWEEN v_dfrom AND v_dlast AND y.secs >= v_mins * 60;
      ELSE
        INSERT INTO k4_candidates
        SELECT a.employee_id,
               COALESCE(a.scheduled_start, a.first_activity, (a.day::timestamp + make_interval(hours => v_ds)) AT TIME ZONE a.timezone),
               'd:' || a.day,
               jsonb_strip_nulls(jsonb_build_object(
                 'day', a.day,
                 'minutes', CASE r.type
                   WHEN 'late_start' THEN round(a.late_seconds / 60.0)
                   WHEN 'early_departure' THEN round(a.early_seconds / 60.0)
                   WHEN 'overtime' THEN round((a.at_work_seconds - a.scheduled_seconds) / 60.0)
                   WHEN 'unproductive_day' THEN round(a.unproductive_seconds / 60.0)
                   WHEN 'low_productive_day' THEN round(a.productive_seconds / 60.0) END,
                 'schedule', a.schedule_name))
        FROM public.attendance_days_core(r.company_id, NULL, NULL, v_dfrom, v_dlast + 1, v_emps,
                                         r.type IN ('unproductive_day', 'low_productive_day')) a
        WHERE CASE r.type
          WHEN 'late_start' THEN a.late_seconds IS NOT NULL AND a.late_seconds >= v_mins * 60
          WHEN 'early_departure' THEN a.early_seconds IS NOT NULL AND a.early_seconds >= v_mins * 60
          WHEN 'absence' THEN a.absent
          WHEN 'overtime' THEN a.day_type = 'workday' AND a.at_work_seconds IS NOT NULL AND a.scheduled_seconds IS NOT NULL
                               AND a.at_work_seconds >= a.scheduled_seconds + v_mins * 60
          WHEN 'unproductive_day' THEN a.unproductive_seconds >= v_mins * 60
          WHEN 'low_productive_day' THEN a.day_type = 'workday' AND a.first_activity IS NOT NULL AND a.productive_seconds < v_mins * 60
          ELSE false END;
      END IF;
      UPDATE public.event_rules SET evaluated_day = GREATEST(evaluated_day, v_dlast) WHERE id = r.id;
    END IF;
  END IF;

  WITH ins AS (
    INSERT INTO public.activity_events (company_id, rule_id, employee_id, occurred_at, period_key, details)
    SELECT r.company_id, r.id, c.employee_id, c.occurred_at, c.period_key, c.details FROM k4_candidates c
    ON CONFLICT (rule_id, employee_id, period_key) DO NOTHING
    RETURNING id
  ), q AS (
    INSERT INTO public.notification_deliveries (company_id, channel_id, event_id)
    SELECT r.company_id, ch.id, ins.id
    FROM ins CROSS JOIN public.notification_channels ch
    WHERE ch.id = ANY (r.channel_ids) AND ch.company_id = r.company_id AND ch.enabled
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_n FROM ins;
  UPDATE public.event_rules SET last_run_at = now(), last_error = NULL WHERE id = r.id;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.evaluate_event_rule(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_event_rule(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Job: every enabled rule, one failure does not stop the others (recorded on the rule).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.evaluate_event_rules()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_new int := 0;
  v_rules int := 0;
  v_errors int := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('event_rules', 0)) THEN
    RETURN jsonb_build_object('skipped', 'another evaluation is running');
  END IF;
  FOR v_id IN SELECT id FROM public.event_rules WHERE enabled ORDER BY company_id, id LOOP
    BEGIN
      v_new := v_new + public.evaluate_event_rule(v_id);
      v_rules := v_rules + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors + 1;
      UPDATE public.event_rules SET last_run_at = now(), last_error = left(SQLERRM, 300) WHERE id = v_id;
      RAISE WARNING 'event rule % failed: %', v_id, SQLERRM;
    END;
  END LOOP;
  RETURN jsonb_build_object('rules', v_rules, 'new_events', v_new, 'errors', v_errors);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.evaluate_event_rules() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_event_rules() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('event-rules', '*/5 * * * *', 'SELECT public.evaluate_event_rules()');
  ELSE
    RAISE WARNING 'pg_cron is not installed: schedule SELECT public.evaluate_event_rules() every 5 minutes another way';
  END IF;
END $$;
