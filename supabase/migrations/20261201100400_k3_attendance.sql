-- K3 (Kickidler gap analysis G7): first/last activity per hour, the attendance computation and its
-- read APIs. Rulings in tasks/k3-attendance.md. Forward-only and idempotent.

-- ---------------------------------------------------------------------------
-- 1. First and last active second per (hour, device, username), maintained by the rollup job.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_bounds (
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  hour         timestamptz NOT NULL CHECK (extract(epoch FROM hour) % 3600 = 0),
  device_id    text NOT NULL,
  username     text NOT NULL DEFAULT '',
  first_active timestamptz NOT NULL,
  last_active  timestamptz NOT NULL,
  PRIMARY KEY (company_id, hour, device_id, username),
  CHECK (first_active >= hour AND last_active <= hour + interval '1 hour' AND last_active >= first_active)
);
CREATE INDEX IF NOT EXISTS activity_bounds_device_idx ON public.activity_bounds (company_id, device_id, hour);
ALTER TABLE public.activity_bounds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.activity_bounds FROM anon, authenticated;

-- rollup_device_range from K2, now also writing activity_bounds.
CREATE OR REPLACE FUNCTION public.rollup_device_range(_company uuid, _device_id text, _from timestamptz, _to timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_cap      constant int := 300;
  c_lookback constant int := 7 * 86400;
  v_now  bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  v_from bigint;
  v_to   bigint;
  v_t0   bigint;
  v_app_ts bigint;
  v_app  text;
  v_domain text;
  v_browser text;
  v_state text;
  v_user text;
  v_rows int;
BEGIN
  IF _company IS NULL OR _device_id IS NULL OR _from IS NULL OR _to IS NULL THEN
    RAISE EXCEPTION 'company, device and range are required' USING ERRCODE = '22023';
  END IF;
  v_from := floor(extract(epoch FROM _from) / 3600)::bigint * 3600;
  v_to := ceil(extract(epoch FROM _to) / 3600)::bigint * 3600;
  IF v_to <= v_from THEN
    RETURN 0;
  END IF;
  IF v_to - v_from > 31 * 86400 THEN
    RAISE EXCEPTION 'Range must not exceed 31 days' USING ERRCODE = '22023';
  END IF;

  -- State at v_from, from the last state-carrying events before it (partial index, no heartbeats).
  SELECT e.ts, lower(f.app) INTO v_app_ts, v_app
  FROM public.events e CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
  WHERE e.company_id = _company AND e.device_id = _device_id AND e.type = 'app_usage'
    AND e.ts < v_from AND e.ts >= v_from - c_lookback
  ORDER BY e.ts DESC LIMIT 1;

  SELECT regexp_replace(f.domain, '^www\.', ''), e.data ->> 'browser' INTO v_domain, v_browser
  FROM public.events e CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
  WHERE e.company_id = _company AND e.device_id = _device_id AND e.type = 'web_activity'
    AND COALESCE(e.data ->> 'action', 'page_visit') = 'page_visit'
    AND e.ts < v_from AND e.ts >= COALESCE(v_app_ts, v_from - 3600)
  ORDER BY e.ts DESC LIMIT 1;

  SELECT CASE
           WHEN e.type = 'idle' AND e.data ->> 'state' = 'idle' THEN 'idle'
           WHEN e.type = 'lock' THEN 'away'
           WHEN e.type = 'session' AND e.data ->> 'action' = 'logout' THEN 'off'
           ELSE 'active' END
  INTO v_state
  FROM public.events e
  WHERE e.company_id = _company AND e.device_id = _device_id
    AND e.type IN ('app_usage', 'idle', 'lock', 'unlock', 'session')
    AND e.ts < v_from AND e.ts >= v_from - c_lookback
  ORDER BY e.ts DESC LIMIT 1;

  -- Presence carried into the range: the last event shortly before it.
  SELECT e.ts, NULLIF(lower(btrim(e.username)), '') INTO v_t0, v_user
  FROM public.events e
  WHERE e.company_id = _company AND e.device_id = _device_id
    AND e.ts < v_from AND e.ts >= v_from - c_cap
  ORDER BY e.ts DESC LIMIT 1;

  DELETE FROM public.activity_hourly h
  WHERE h.company_id = _company AND h.device_id = _device_id
    AND h.hour >= to_timestamp(v_from) AND h.hour < to_timestamp(v_to);
  DELETE FROM public.activity_bounds bd
  WHERE bd.company_id = _company AND bd.device_id = _device_id
    AND bd.hour >= to_timestamp(v_from) AND bd.hour < to_timestamp(v_to);

  WITH markers AS (
    SELECT m.*, row_number() OVER (ORDER BY m.t, m.seq, m.eid) AS ord
    FROM (
      SELECT v_t0 AS t, 0 AS seq, NULL::uuid AS eid,
             COALESCE(v_app, '') AS set_app, COALESCE(v_domain, '') AS set_domain, v_browser AS set_browser,
             COALESCE(v_state, 'active') AS set_state, v_user AS uname
      WHERE v_t0 IS NOT NULL
      UNION ALL
      SELECT CASE WHEN e.type = 'idle' AND e.data ->> 'state' = 'idle'
                  THEN e.ts - LEAST(COALESCE(public.jsonb_seconds(e.data, 'idle_seconds'), 0), 3600)
                  ELSE e.ts END,
             -- Same-second ties: app switch first (it clears the domain), heartbeats last.
             CASE e.type WHEN 'app_usage' THEN 1 WHEN 'heartbeat' THEN 3 ELSE 2 END, e.id,
             CASE WHEN e.type = 'app_usage' THEN COALESCE(lower(f.app), '') END,
             CASE WHEN e.type = 'app_usage' THEN ''
                  WHEN e.type = 'web_activity' AND COALESCE(e.data ->> 'action', 'page_visit') = 'page_visit'
                  THEN COALESCE(regexp_replace(f.domain, '^www\.', ''), '') END,
             CASE WHEN e.type = 'web_activity' AND COALESCE(e.data ->> 'action', 'page_visit') = 'page_visit'
                  THEN COALESCE(e.data ->> 'browser', '') END,
             CASE WHEN e.type = 'app_usage' THEN 'active'
                  WHEN e.type = 'idle' THEN CASE WHEN e.data ->> 'state' = 'idle' THEN 'idle' ELSE 'active' END
                  WHEN e.type = 'lock' THEN 'away'
                  WHEN e.type = 'unlock' THEN 'active'
                  WHEN e.type = 'session' AND e.data ->> 'action' = 'logout' THEN 'off'
                  WHEN e.type = 'session' AND e.data ->> 'action' = 'login' THEN 'active' END,
             NULLIF(lower(btrim(e.username)), '')
      FROM public.events e CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
      WHERE e.company_id = _company AND e.device_id = _device_id
        AND e.ts >= v_from - c_cap AND e.ts < v_to + 3600 AND e.ts <= v_now + 300
        AND e.type IN ('app_usage', 'web_activity', 'idle', 'lock', 'unlock', 'session', 'heartbeat')
    ) m
  ),
  grouped AS (
    SELECT mk.*,
           count(mk.set_app) OVER w AS g_app, count(mk.set_domain) OVER w AS g_dom,
           count(mk.set_state) OVER w AS g_state, count(mk.uname) OVER w AS g_user,
           lead(mk.t) OVER (ORDER BY mk.ord) AS next_t
    FROM markers mk
    WINDOW w AS (ORDER BY mk.ord ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
  ),
  carried AS (
    SELECT g.t, g.next_t,
           first_value(g.set_app) OVER (PARTITION BY g.g_app ORDER BY g.ord) AS app,
           first_value(g.set_domain) OVER (PARTITION BY g.g_dom ORDER BY g.ord) AS domain,
           first_value(g.set_browser) OVER (PARTITION BY g.g_dom ORDER BY g.ord) AS browser,
           first_value(g.set_state) OVER (PARTITION BY g.g_state ORDER BY g.ord) AS state,
           first_value(g.uname) OVER (PARTITION BY g.g_user ORDER BY g.ord) AS uname
    FROM grouped g
  ),
  seg AS (
    SELECT GREATEST(c.t, v_from) AS s,
           LEAST(COALESCE(c.next_t, v_now), c.t + c_cap, v_now, v_to) AS e,
           COALESCE(c.app, '') AS app,
           CASE WHEN public.browser_matches_app(c.browser, c.app) THEN COALESCE(c.domain, '') ELSE '' END AS domain,
           COALESCE(c.state, 'active') AS state,
           COALESCE(c.uname, '') AS uname
    FROM carried c
  ),
  pieces AS (
    SELECT h AS hour_s, s2.app, s2.domain, s2.state, s2.uname,
           GREATEST(s2.s, h) AS ps, LEAST(s2.e, h + 3600) AS pe,
           LEAST(s2.e, h + 3600) - GREATEST(s2.s, h) AS secs
    FROM seg s2
    CROSS JOIN LATERAL generate_series((s2.s / 3600) * 3600, ((s2.e - 1) / 3600) * 3600, 3600) AS h
    WHERE s2.e > s2.s AND s2.state IN ('active', 'idle')
  ),
  agg AS (
    SELECT p.hour_s, p.uname, left(p.app, 256) AS app, left(p.domain, 256) AS domain,
           COALESCE(sum(p.secs) FILTER (WHERE p.state = 'active'), 0)::int AS active,
           COALESCE(sum(p.secs) FILTER (WHERE p.state = 'idle'), 0)::int AS idle
    FROM pieces p
    WHERE p.secs > 0
    GROUP BY 1, 2, 3, 4
  ),
  existing AS (
    SELECT i.id, i.app, i.domain FROM public.activity_items i
    WHERE i.company_id = _company AND (i.app, i.domain) IN (SELECT a.app, a.domain FROM agg a)
  ),
  created AS (
    -- Only the rollup job writes items, under its advisory lock, so no row is missed here.
    INSERT INTO public.activity_items (company_id, app, domain, category)
    SELECT _company, n.app, n.domain, public.item_category(_company, NULLIF(n.app, ''), NULLIF(n.domain, ''))
    FROM (SELECT DISTINCT a.app, a.domain FROM agg a
          WHERE NOT EXISTS (SELECT 1 FROM existing x WHERE x.app = a.app AND x.domain = a.domain)) n
    ON CONFLICT (company_id, app, domain) DO NOTHING
    RETURNING id, app, domain
  ),
  ids AS (
    SELECT * FROM existing UNION ALL SELECT * FROM created
  ),
  bnd AS (
    -- K3: first and last active second per hour and identity (attendance first/last activity).
    INSERT INTO public.activity_bounds (company_id, hour, device_id, username, first_active, last_active)
    SELECT _company, to_timestamp(p.hour_s), _device_id, p.uname, to_timestamp(min(p.ps)), to_timestamp(max(p.pe))
    FROM pieces p WHERE p.state = 'active' AND p.secs > 0
    GROUP BY p.hour_s, p.uname
    RETURNING 1
  )
  INSERT INTO public.activity_hourly (company_id, hour, device_id, username, item_id, active_seconds, idle_seconds)
  SELECT _company, to_timestamp(a.hour_s), _device_id, a.uname, ids.id, a.active, a.idle
  FROM agg a JOIN ids ON ids.app = a.app AND ids.domain = a.domain;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  -- K2: keep the daily read model in step (whole local days around the recomputed hours).
  PERFORM public.rollup_daily_for_device(_company, _device_id, to_timestamp(v_from), to_timestamp(v_to));
  RETURN v_rows;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.rollup_device_range(uuid, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rollup_device_range(uuid, text, timestamptz, timestamptz) TO service_role;

-- Retention: activity_rollups also covers activity_bounds.
CREATE OR REPLACE FUNCTION public.purge_expired_rows(_data_type text, _batch integer DEFAULT 5000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_batch   int := LEAST(GREATEST(COALESCE(_batch, 5000), 1), 50000);
  v_total   int := 0;
  v_n       int;
  v_company uuid;
  v_cutoff  timestamptz;
BEGIN
  IF _data_type NOT IN ('events', 'usb_events', 'alerts', 'sessions', 'audit_events', 'activity_rollups') THEN
    RAISE EXCEPTION 'Unknown data type %', _data_type USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('monisys.retention', 'on', true);
  IF _data_type = 'audit_events' THEN
    PERFORM set_config('monisys.audit_purge', 'on', true);
  END IF;
  FOR v_company IN SELECT c.id FROM public.companies c ORDER BY c.id LOOP
    v_cutoff := now() - make_interval(days => public.retention_days_for(v_company, _data_type));
    IF _data_type IN ('events', 'usb_events', 'alerts') THEN
      EXECUTE format('DELETE FROM public.%1$I WHERE id IN (SELECT id FROM public.%1$I
                      WHERE company_id = $1 AND ts < $2 ORDER BY ts LIMIT $3)', _data_type)
        USING v_company, floor(extract(epoch FROM v_cutoff))::bigint, v_batch - v_total;
    ELSIF _data_type = 'sessions' THEN
      DELETE FROM public.sessions WHERE id IN (
        SELECT s.id FROM public.sessions s
        WHERE s.company_id = v_company AND s.status NOT IN ('active', 'idle') AND s.login_time < v_cutoff
        ORDER BY s.login_time LIMIT v_batch - v_total);
    ELSIF _data_type = 'activity_rollups' THEN
      DELETE FROM public.activity_hourly WHERE ctid = ANY (ARRAY(
        SELECT h.ctid FROM public.activity_hourly h
        WHERE h.company_id = v_company AND h.hour < v_cutoff
        ORDER BY h.hour LIMIT v_batch - v_total));
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_total := v_total + v_n;
      DELETE FROM public.activity_bounds WHERE ctid = ANY (ARRAY(
        SELECT bd.ctid FROM public.activity_bounds bd
        WHERE bd.company_id = v_company AND bd.hour < v_cutoff
        ORDER BY bd.hour LIMIT GREATEST(v_batch - v_total, 0)));
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_total := v_total + v_n;
      DELETE FROM public.activity_daily WHERE ctid = ANY (ARRAY(
        SELECT d.ctid FROM public.activity_daily d
        WHERE d.company_id = v_company AND d.day < (v_cutoff AT TIME ZONE 'UTC')::date
        ORDER BY d.day LIMIT GREATEST(v_batch - v_total, 0)));
    ELSE
      DELETE FROM public.audit_events WHERE id IN (
        SELECT a.id FROM public.audit_events a
        WHERE a.company_id = v_company AND a.occurred_at < v_cutoff
        ORDER BY a.id LIMIT v_batch - v_total);
    END IF;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
    EXIT WHEN v_total >= v_batch;
  END LOOP;
  PERFORM set_config('monisys.audit_purge', 'off', true);
  PERFORM set_config('monisys.retention', 'off', true);
  RETURN v_total;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.purge_expired_rows(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_rows(text, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Attendance per employee and attendance day.
--   tz          : employee time zone, else company time zone
--   day window  : [day + day_start, day + 1 + day_start) in tz (company attendance_day_start)
--   schedule    : employee assignment > nearest department assignment up the tree > company default
--   expected    : schedule weekday or calendar workday/short day, not a holiday, not time off
--   presence    : first/last activity (activity_bounds) and approved offline activity
--   late        : expected, presence starts after start + late tolerance  (late_seconds from start)
--   early       : expected, the shift has ended, presence ends before end - early tolerance
--   absent      : expected, start + late tolerance has passed, no presence
-- Range: whole days, _to exclusive, at most 93 days; at most 500 employee ids.
-- ---------------------------------------------------------------------------
-- _with_totals = false skips the activity sums (late/early/absent only; used by attendance_counts).
DROP FUNCTION IF EXISTS public.attendance_days(date, date, uuid, uuid[]);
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
SET work_mem = '64MB'
AS $$
#variable_conflict use_column
DECLARE
  v_company uuid := public.analytics_gate();
  v_scope   uuid[] := public.activity_scope_departments();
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
  IF COALESCE(cardinality(_employee_ids), 0) > 500 THEN
    RAISE EXCEPTION 'At most 500 employees per request' USING ERRCODE = '22023';
  END IF;
  SELECT c.timezone, c.attendance_day_start INTO v_ctz, v_ds FROM public.companies c WHERE c.id = v_company;
  v_ctz := COALESCE(v_ctz, 'UTC');
  v_ds := COALESCE(v_ds, 0);
  v_depts := public.analytics_department_filter(v_company, _department_id, v_scope);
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
REVOKE EXECUTE ON FUNCTION public.attendance_days(date, date, uuid, uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attendance_days(date, date, uuid, uuid[], boolean) TO authenticated;

-- Counts for the Workforce dashboard: current and previous period of the same length.
CREATE OR REPLACE FUNCTION public.attendance_counts(
  _from date, _to date, _department_id uuid DEFAULT NULL, _employee_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH cur AS (SELECT * FROM public.attendance_days(_from, _to, _department_id, _employee_ids, false)),
       prev AS (SELECT * FROM public.attendance_days(_from - (_to - _from), _from, _department_id, _employee_ids, false))
  SELECT jsonb_build_object(
    'current', (SELECT jsonb_build_object(
        'workdays', count(*) FILTER (WHERE day_type = 'workday'),
        'late', count(*) FILTER (WHERE late_seconds IS NOT NULL),
        'early', count(*) FILTER (WHERE early_seconds IS NOT NULL),
        'absent', count(*) FILTER (WHERE absent),
        'with_schedule', count(DISTINCT employee_id) FILTER (WHERE schedule_id IS NOT NULL)) FROM cur),
    'previous', (SELECT jsonb_build_object(
        'workdays', count(*) FILTER (WHERE day_type = 'workday'),
        'late', count(*) FILTER (WHERE late_seconds IS NOT NULL),
        'early', count(*) FILTER (WHERE early_seconds IS NOT NULL),
        'absent', count(*) FILTER (WHERE absent)) FROM prev))
$$;
REVOKE EXECUTE ON FUNCTION public.attendance_counts(date, date, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.attendance_counts(date, date, uuid, uuid[]) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Rebuild the last 35 days so first/last activity is exact for recent history.
-- ---------------------------------------------------------------------------
DO $$
DECLARE c uuid;
BEGIN
  FOR c IN SELECT DISTINCT e.company_id FROM public.events e
           WHERE e.company_id IS NOT NULL AND e.ts >= extract(epoch FROM now() - interval '35 days')::bigint LOOP
    PERFORM public.rollup_activity_backfill(c, now() - interval '35 days', now());
  END LOOP;
END $$;

-- Older hours keep their rollups but have no exact bounds: record whole-hour bounds so attendance
-- shows first/last activity to the hour instead of reporting those days as absent.
INSERT INTO public.activity_bounds (company_id, hour, device_id, username, first_active, last_active)
SELECT h.company_id, h.hour, h.device_id, h.username, h.hour, h.hour + interval '1 hour'
FROM public.activity_hourly h
WHERE NOT EXISTS (SELECT 1 FROM public.activity_bounds b
                  WHERE b.company_id = h.company_id AND b.hour = h.hour AND b.device_id = h.device_id AND b.username = h.username)
GROUP BY h.company_id, h.hour, h.device_id, h.username
HAVING sum(h.active_seconds) > 0
ON CONFLICT DO NOTHING;
