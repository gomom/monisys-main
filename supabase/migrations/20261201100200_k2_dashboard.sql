-- K2 (Kickidler gap analysis G4, G5): dashboard summary and live monitoring read APIs, plus a
-- daily read model so multi-day dashboards stay fast (load test: tasks/k2-dashboard.md).
-- Forward-only and idempotent.

-- ---------------------------------------------------------------------------
-- 1. Daily read model
--   activity_subjects : one integer id per (company, device, username) agent identity
--   activity_daily    : seconds per (company, local day in the company time zone, subject, item)
-- Maintained by rollup_device_range (whole local days around recomputed hours) and rebuilt for a
-- company when its time zone changes. Hours are assigned to the local day in which they start.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_subjects (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  device_id  text NOT NULL,
  username   text NOT NULL DEFAULT '',
  UNIQUE (company_id, device_id, username)
);
CREATE TABLE IF NOT EXISTS public.activity_daily (
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  day            date NOT NULL,
  subject_id     bigint NOT NULL REFERENCES public.activity_subjects(id) ON DELETE CASCADE,
  item_id        bigint NOT NULL REFERENCES public.activity_items(id) ON DELETE CASCADE,
  active_seconds integer NOT NULL DEFAULT 0 CHECK (active_seconds BETWEEN 0 AND 90000),
  idle_seconds   integer NOT NULL DEFAULT 0 CHECK (idle_seconds BETWEEN 0 AND 90000),
  PRIMARY KEY (company_id, day, subject_id, item_id)
);
CREATE INDEX IF NOT EXISTS activity_daily_subject_idx ON public.activity_daily (subject_id, day);
CREATE INDEX IF NOT EXISTS activity_daily_item_idx ON public.activity_daily (item_id);
ALTER TABLE public.activity_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.activity_subjects, public.activity_daily FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.rollup_daily_for_device(_company uuid, _device_id text, _from timestamptz, _to timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tz text;
  v_d1 date;
  v_d2 date;
  v_lo timestamptz;
  v_hi timestamptz;
  v_n  int;
BEGIN
  IF _company IS NULL OR _device_id IS NULL OR _from IS NULL OR _to IS NULL OR _to <= _from THEN
    RETURN 0;
  END IF;
  SELECT c.timezone INTO v_tz FROM public.companies c WHERE c.id = _company;
  v_tz := COALESCE(v_tz, 'UTC');
  v_d1 := (_from AT TIME ZONE v_tz)::date;
  v_d2 := ((_to - interval '1 second') AT TIME ZONE v_tz)::date;
  v_lo := v_d1::timestamp AT TIME ZONE v_tz;
  v_hi := (v_d2 + 1)::timestamp AT TIME ZONE v_tz;

  INSERT INTO public.activity_subjects (company_id, device_id, username)
  SELECT DISTINCT _company, _device_id, h.username FROM public.activity_hourly h
  WHERE h.company_id = _company AND h.device_id = _device_id AND h.hour >= v_lo AND h.hour < v_hi
  ON CONFLICT (company_id, device_id, username) DO NOTHING;

  DELETE FROM public.activity_daily d
  USING public.activity_subjects s
  WHERE s.company_id = _company AND s.device_id = _device_id AND d.subject_id = s.id
    AND d.company_id = _company AND d.day BETWEEN v_d1 AND v_d2;

  INSERT INTO public.activity_daily (company_id, day, subject_id, item_id, active_seconds, idle_seconds)
  SELECT _company, (h.hour AT TIME ZONE v_tz)::date, s.id, h.item_id, sum(h.active_seconds), sum(h.idle_seconds)
  FROM public.activity_hourly h
  JOIN public.activity_subjects s ON s.company_id = _company AND s.device_id = _device_id AND s.username = h.username
  WHERE h.company_id = _company AND h.device_id = _device_id AND h.hour >= v_lo AND h.hour < v_hi
  GROUP BY 2, 3, 4;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.rollup_daily_for_device(uuid, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rollup_daily_for_device(uuid, text, timestamptz, timestamptz) TO service_role;

-- Full rebuild of a company's daily model (after a time zone change, or by hand).
CREATE OR REPLACE FUNCTION public.rebuild_activity_daily(_company uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET work_mem = '64MB'
AS $$
DECLARE
  v_tz text;
  v_n  int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('activity_rollup', 0));
  SELECT c.timezone INTO v_tz FROM public.companies c WHERE c.id = _company;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown company' USING ERRCODE = '22023';
  END IF;
  v_tz := COALESCE(v_tz, 'UTC');
  INSERT INTO public.activity_subjects (company_id, device_id, username)
  SELECT DISTINCT _company, h.device_id, h.username FROM public.activity_hourly h WHERE h.company_id = _company
  ON CONFLICT (company_id, device_id, username) DO NOTHING;
  DELETE FROM public.activity_daily d WHERE d.company_id = _company;
  INSERT INTO public.activity_daily (company_id, day, subject_id, item_id, active_seconds, idle_seconds)
  SELECT _company, (h.hour AT TIME ZONE v_tz)::date, s.id, h.item_id, sum(h.active_seconds), sum(h.idle_seconds)
  FROM public.activity_hourly h
  JOIN public.activity_subjects s ON s.company_id = _company AND s.device_id = h.device_id AND s.username = h.username
  WHERE h.company_id = _company
  GROUP BY 2, 3, 4;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.rebuild_activity_daily(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rebuild_activity_daily(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.companies_rebuild_daily_on_tz()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.timezone IS DISTINCT FROM OLD.timezone THEN
    PERFORM public.rebuild_activity_daily(NEW.id);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.companies_rebuild_daily_on_tz() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS companies_rebuild_daily_on_tz ON public.companies;
CREATE TRIGGER companies_rebuild_daily_on_tz AFTER UPDATE OF timezone ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.companies_rebuild_daily_on_tz();



-- rollup_device_range from K1, now also maintaining the daily model.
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

-- Retention: activity_rollups also covers the daily model.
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

-- Build the daily model from existing hourly rollups.
DO $$
DECLARE c uuid;
BEGIN
  FOR c IN SELECT id FROM public.companies ORDER BY id LOOP
    PERFORM public.rebuild_activity_daily(c);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Read APIs
-- ---------------------------------------------------------------------------
-- Departments a request may filter on: the department and its sub-departments, or NULL (no filter).
-- Raises when the department is not the caller's or lies outside the caller's scope.
CREATE OR REPLACE FUNCTION public.analytics_department_filter(_company uuid, _department_id uuid, _scope uuid[])
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v uuid[];
BEGIN
  IF _department_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = _department_id AND d.company_id = _company) THEN
    RAISE EXCEPTION 'Unknown department' USING ERRCODE = '22023';
  END IF;
  IF _scope IS NOT NULL AND NOT (_department_id = ANY (_scope)) THEN
    RAISE EXCEPTION 'Department is outside your scope' USING ERRCODE = '42501';
  END IF;
  WITH RECURSIVE sub AS (
    SELECT _department_id AS id
    UNION
    SELECT c.id FROM public.departments c JOIN sub ON c.parent_id = sub.id WHERE c.company_id = _company
  )
  SELECT array_agg(id) INTO v FROM sub;
  RETURN v;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.analytics_department_filter(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Dashboard: KPIs (current and previous period), rating timeline, employees and departments,
-- categories, popular apps and websites, and "pay attention" changes, in one call.
--   * Ranges of whole local days (company time zone) over 48 hours read the daily model and get
--     daily buckets; other ranges read hourly rollups (hour-aligned), with hourly buckets up to
--     48 hours and daily buckets beyond.
--   * Apps and websites show the company rating of their category (department overrides apply to
--     every total, but a single label is shown per app).
-- Range <= 366 days; at most 200 employee ids.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dashboard_summary(
  _from timestamptz,
  _to timestamptz,
  _department_id uuid DEFAULT NULL,
  _employee_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
SET work_mem = '64MB'
AS $$
DECLARE
  v_company uuid := public.analytics_gate();
  v_scope   uuid[] := public.activity_scope_departments();
  v_tz      text;
  v_from    timestamptz;
  v_to      timestamptz;
  v_prev    timestamptz;
  v_bucket  text;
  v_daily   boolean;
  v_dfrom   date;
  v_dto     date;
  v_dprev   date;
  v_depts   uuid[];
  v_result  jsonb;
BEGIN
  IF _from IS NULL OR _to IS NULL OR _to <= _from THEN
    RAISE EXCEPTION 'A valid time range is required' USING ERRCODE = '22023';
  END IF;
  IF _to - _from > interval '366 days' THEN
    RAISE EXCEPTION 'Time range must not exceed 366 days' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(_employee_ids), 0) > 200 THEN
    RAISE EXCEPTION 'At most 200 employees per request' USING ERRCODE = '22023';
  END IF;
  SELECT c.timezone INTO v_tz FROM public.companies c WHERE c.id = v_company;
  v_tz := COALESCE(v_tz, 'UTC');
  v_depts := public.analytics_department_filter(v_company, _department_id, v_scope);

  v_daily := _to - _from > interval '48 hours'
             AND (_from AT TIME ZONE v_tz)::time = time '00:00' AND (_to AT TIME ZONE v_tz)::time = time '00:00';
  IF v_daily THEN
    v_dfrom := (_from AT TIME ZONE v_tz)::date;
    v_dto := (_to AT TIME ZONE v_tz)::date;
    v_dprev := v_dfrom - (v_dto - v_dfrom);
    v_from := v_dfrom::timestamp AT TIME ZONE v_tz;
    v_to := v_dto::timestamp AT TIME ZONE v_tz;
    v_prev := v_dprev::timestamp AT TIME ZONE v_tz;
    v_bucket := 'day';
  ELSE
    v_from := to_timestamp(floor(extract(epoch FROM _from) / 3600) * 3600);
    v_to := to_timestamp(ceil(extract(epoch FROM _to) / 3600) * 3600);
    v_prev := v_from - (v_to - v_from);
    v_bucket := CASE WHEN v_to - v_from <= interval '48 hours' THEN 'hour' ELSE 'day' END;
  END IF;

  WITH sm AS (
    -- Agent identities the caller may see, resolved to employees once.
    SELECT s.id AS sid, e.id AS emp, e.full_name, e.department_id AS dept,
           COALESCE(e.id::text, 'u:' || s.username || '@' || s.device_id) AS k,
           CASE WHEN e.id IS NULL THEN s.username || '@' || s.device_id END AS ident
    FROM public.activity_subjects s
    LEFT JOIN public.employee_identities iu
      ON iu.company_id = v_company AND iu.kind = 'username' AND iu.value = s.username AND s.username <> ''
    LEFT JOIN public.employee_identities idv
      ON idv.company_id = v_company AND idv.kind = 'device' AND idv.value = lower(s.device_id)
    LEFT JOIN public.employees e ON e.id = COALESCE(iu.employee_id, idv.employee_id)
    WHERE s.company_id = v_company
      AND (v_scope IS NULL OR e.department_id = ANY (v_scope))
      AND (v_depts IS NULL OR e.department_id = ANY (v_depts))
      AND (_employee_ids IS NULL OR e.id = ANY (_employee_ids))
  ),
  d0 AS NOT MATERIALIZED (
    -- bk: bucket start as a local timestamp (text only for the few output rows).
    SELECT (d.day >= v_dfrom) AS cur, d.day::timestamp AS bk,
           d.subject_id AS sid, d.item_id, d.active_seconds::bigint AS act, d.idle_seconds::bigint AS idl
    FROM public.activity_daily d
    WHERE v_daily AND d.company_id = v_company AND d.day >= v_dprev AND d.day < v_dto
    UNION ALL
    SELECT (h.hour >= v_from),
           CASE WHEN v_bucket = 'hour' THEN h.hour AT TIME ZONE v_tz ELSE date_trunc('day', h.hour AT TIME ZONE v_tz) END,
           s.id, h.item_id, h.active_seconds::bigint, h.idle_seconds::bigint
    FROM public.activity_hourly h
    JOIN public.activity_subjects s ON s.company_id = v_company AND s.device_id = h.device_id AND s.username = h.username
    WHERE NOT v_daily AND h.company_id = v_company AND h.hour >= v_prev AND h.hour < v_to
  ),
  g AS (
    -- One pass over the item rows, two groupings (GROUPING(item_id) = 1 when item_id is not grouped):
    --   gi = 1 : (period, bucket, subject, rating) for KPIs, timeline and rankings
    --            (item -> category -> rating, department override first)
    --   gi = 0 : (period, item) for apps, websites and categories
    SELECT d0.cur, d0.bk, d0.sid, COALESCE(dr.rating, ac.rating) AS rating, d0.item_id,
           GROUPING(d0.item_id) AS gi,
           sum(d0.act) AS act, sum(d0.idl) AS idl,
           COALESCE(sum(d0.act) FILTER (WHERE i.category = 'ai_platforms'), 0) AS ai
    FROM d0
    JOIN sm ON sm.sid = d0.sid
    JOIN public.activity_items i ON i.id = d0.item_id
    LEFT JOIN public.department_category_ratings dr ON dr.department_id = sm.dept AND dr.category_key = i.category
    LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = i.category
    GROUP BY GROUPING SETS ((d0.cur, d0.bk, d0.sid, COALESCE(dr.rating, ac.rating)), (d0.cur, d0.item_id))
  ),
  b AS (
    SELECT g.cur, g.bk, g.sid, g.rating, g.act, g.idl, g.ai FROM g WHERE g.gi = 1
  ),
  itn AS (
    SELECT g.cur, g.act, i.app, i.domain, i.category, ac.rating
    FROM g
    JOIN public.activity_items i ON i.id = g.item_id
    LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = i.category
    WHERE g.gi = 0
  ),
  cat AS (
    SELECT n.cur, n.category, sum(n.act) AS act FROM itn n GROUP BY 1, 2
  ),
  subj AS (
    SELECT x.cur, sm.k, max(sm.emp::text)::uuid AS emp, max(sm.full_name) AS name, max(sm.dept::text)::uuid AS dept,
           max(sm.ident) AS ident, sum(x.act) AS act, sum(x.idl) AS idl, sum(x.prod) AS prod, sum(x.unprod) AS unprod
    FROM (SELECT b.cur, b.sid, sum(b.act) AS act, sum(b.idl) AS idl,
                 COALESCE(sum(b.act) FILTER (WHERE b.rating = 'productive'), 0) AS prod,
                 COALESCE(sum(b.act) FILTER (WHERE b.rating = 'unproductive'), 0) AS unprod
          FROM b GROUP BY 1, 2) x
    JOIN sm ON sm.sid = x.sid
    GROUP BY x.cur, sm.k
  ),
  subj2 AS (
    SELECT COALESCE(c.emp, p.emp) AS emp, COALESCE(c.name, p.name) AS name, COALESCE(c.dept, p.dept) AS dept,
           COALESCE(c.ident, p.ident) AS ident,
           COALESCE(c.act, 0) AS act, COALESCE(c.prod, 0) AS prod, COALESCE(c.unprod, 0) AS unprod,
           COALESCE(p.act, 0) AS p_act, COALESCE(p.prod, 0) AS p_prod, COALESCE(p.unprod, 0) AS p_unprod
    FROM (SELECT * FROM subj WHERE cur) c
    FULL JOIN (SELECT * FROM subj WHERE NOT cur) p ON c.k = p.k
  ),
  kpi AS (
    SELECT b.cur,
           COALESCE(sum(b.act), 0) AS active, COALESCE(sum(b.idl), 0) AS idle,
           COALESCE(sum(b.act) FILTER (WHERE b.rating = 'productive'), 0) AS productive,
           COALESCE(sum(b.act) FILTER (WHERE b.rating = 'neutral'), 0) AS neutral,
           COALESCE(sum(b.act) FILTER (WHERE b.rating = 'unproductive'), 0) AS unproductive,
           COALESCE(sum(b.act) FILTER (WHERE b.rating IS NULL), 0) AS undefined,
           COALESCE(sum(b.ai), 0) AS ai,
           (SELECT count(DISTINCT sm.k) FROM (SELECT DISTINCT b2.sid FROM b b2 WHERE b2.cur = b.cur AND b2.act > 0) z
             JOIN sm ON sm.sid = z.sid) AS people
    FROM b GROUP BY b.cur
  )
  SELECT jsonb_build_object(
    'range', jsonb_build_object('from', v_from, 'to', v_to, 'previous_from', v_prev, 'bucket', v_bucket,
                                'timezone', v_tz, 'source', CASE WHEN v_daily THEN 'daily' ELSE 'hourly' END),
    'kpis', jsonb_build_object(
      'current', (SELECT to_jsonb(k) - 'cur' FROM kpi k WHERE k.cur),
      'previous', (SELECT to_jsonb(k) - 'cur' FROM kpi k WHERE NOT k.cur)),
    'timeline', COALESCE((
      SELECT jsonb_agg(t ORDER BY t.bucket) FROM (
        SELECT CASE WHEN v_bucket = 'hour' THEN to_char(b.bk, 'YYYY-MM-DD"T"HH24:00') ELSE to_char(b.bk, 'YYYY-MM-DD') END AS bucket,
               COALESCE(sum(b.act) FILTER (WHERE b.rating = 'productive'), 0) AS productive,
               COALESCE(sum(b.act) FILTER (WHERE b.rating = 'neutral'), 0) AS neutral,
               COALESCE(sum(b.act) FILTER (WHERE b.rating = 'unproductive'), 0) AS unproductive,
               COALESCE(sum(b.act) FILTER (WHERE b.rating IS NULL), 0) AS undefined,
               COALESCE(sum(b.idl), 0) AS idle
        FROM b WHERE b.cur GROUP BY b.bk) t), '[]'::jsonb),
    'employees', COALESCE((
      SELECT jsonb_agg(s ORDER BY s.active DESC, s.name) FROM (
        SELECT s2.emp AS employee_id, COALESCE(s2.name, split_part(s2.ident, '@', 1)) AS name, s2.dept AS department_id,
               s2.emp IS NULL AS unbound, s2.act AS active, s2.prod AS productive, s2.unprod AS unproductive,
               s2.p_act AS previous_active, s2.p_prod AS previous_productive, s2.p_unprod AS previous_unproductive
        FROM subj2 s2 WHERE s2.act > 0 OR s2.p_act > 0
        ORDER BY s2.act DESC, 2 LIMIT 500) s), '[]'::jsonb),
    'departments', COALESCE((
      SELECT jsonb_agg(d ORDER BY d.active DESC, d.name) FROM (
        SELECT s2.dept AS department_id, COALESCE(dp.name, 'No department') AS name,
               sum(s2.act) AS active, sum(s2.prod) AS productive, sum(s2.unprod) AS unproductive,
               sum(s2.p_act) AS previous_active, sum(s2.p_prod) AS previous_productive, sum(s2.p_unprod) AS previous_unproductive
        FROM subj2 s2 LEFT JOIN public.departments dp ON dp.id = s2.dept
        WHERE s2.emp IS NOT NULL
        GROUP BY s2.dept, dp.name) d), '[]'::jsonb),
    'categories', COALESCE((
      SELECT jsonb_agg(c ORDER BY c.active DESC, c.key) FROM (
        SELECT x.category AS key, COALESCE(max(ac.label), x.category) AS label, max(ac.rating) AS rating,
               COALESCE(sum(x.act) FILTER (WHERE x.cur), 0) AS active,
               COALESCE(sum(x.act) FILTER (WHERE NOT x.cur), 0) AS previous_active
        FROM cat x LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = x.category
        GROUP BY x.category
        HAVING COALESCE(sum(x.act) FILTER (WHERE x.cur), 0) > 0
        ORDER BY 4 DESC, 1 LIMIT 12) c), '[]'::jsonb),
    'apps', COALESCE((
      SELECT jsonb_agg(x ORDER BY x.active DESC, x.name) FROM (
        SELECT n.app AS name, (array_agg(n.rating ORDER BY n.cur DESC, n.act DESC))[1] AS rating,
               (array_agg(n.category ORDER BY n.cur DESC, n.act DESC))[1] AS category,
               COALESCE(sum(n.act) FILTER (WHERE n.cur), 0) AS active,
               COALESCE(sum(n.act) FILTER (WHERE NOT n.cur), 0) AS previous_active
        FROM itn n WHERE n.app <> '' GROUP BY n.app
        HAVING COALESCE(sum(n.act) FILTER (WHERE n.cur), 0) > 0
        ORDER BY 4 DESC, 1 LIMIT 10) x), '[]'::jsonb),
    'websites', COALESCE((
      SELECT jsonb_agg(x ORDER BY x.active DESC, x.name) FROM (
        SELECT n.domain AS name, (array_agg(n.rating ORDER BY n.cur DESC, n.act DESC))[1] AS rating,
               (array_agg(n.category ORDER BY n.cur DESC, n.act DESC))[1] AS category,
               COALESCE(sum(n.act) FILTER (WHERE n.cur), 0) AS active,
               COALESCE(sum(n.act) FILTER (WHERE NOT n.cur), 0) AS previous_active
        FROM itn n WHERE n.domain <> '' GROUP BY n.domain
        HAVING COALESCE(sum(n.act) FILTER (WHERE n.cur), 0) > 0
        ORDER BY 4 DESC, 1 LIMIT 10) x), '[]'::jsonb),
    'attention', COALESCE((
      SELECT jsonb_agg(a) FROM (
        (SELECT 'productive_share' AS metric, s2.emp AS employee_id, s2.name,
                round(100.0 * s2.prod / s2.act, 1) AS current, round(100.0 * s2.p_prod / s2.p_act, 1) AS previous
         FROM subj2 s2
         WHERE s2.emp IS NOT NULL AND s2.act >= 1800 AND s2.p_act >= 1800
           AND round(100.0 * s2.prod / s2.act, 1) <> round(100.0 * s2.p_prod / s2.p_act, 1)
         ORDER BY abs(1.0 * s2.prod / s2.act - 1.0 * s2.p_prod / s2.p_act) DESC, s2.name LIMIT 5)
        UNION ALL
        (SELECT 'unproductive_increase', s2.emp, s2.name, s2.unprod, s2.p_unprod
         FROM subj2 s2
         WHERE s2.emp IS NOT NULL AND s2.unprod - s2.p_unprod >= 900
         ORDER BY s2.unprod - s2.p_unprod DESC, s2.name LIMIT 5)) a), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.dashboard_summary(timestamptz, timestamptz, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dashboard_summary(timestamptz, timestamptz, uuid, uuid[]) TO authenticated;

-- ---------------------------------------------------------------------------
-- Live monitoring: one row per device the caller may see (at most 2000).
--   status  : online when the device checked in within 3 minutes
--   state   : active / idle / away (locked) / off (logged out), from the latest state event
--   since   : online -> the agent's session start (heartbeat); offline -> last check-in
--   app/domain : latest foreground app and site (no window titles)
--   work_related_today : productive + neutral seconds since local midnight (company time zone)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.live_status(_department_id uuid DEFAULT NULL)
RETURNS TABLE (
  device_id text, username text, employee_id uuid, employee_name text, department_id uuid,
  status text, state text, since timestamptz, last_seen timestamptz,
  current_app text, current_domain text, work_related_today bigint, active_today bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_company uuid := public.analytics_gate();
  v_scope   uuid[] := public.activity_scope_departments();
  v_tz      text;
  v_midnight timestamptz;
  v_now     bigint := floor(extract(epoch FROM now()))::bigint;
  v_depts   uuid[];
BEGIN
  SELECT c.timezone INTO v_tz FROM public.companies c WHERE c.id = v_company;
  v_tz := COALESCE(v_tz, 'UTC');
  v_midnight := date_trunc('day', now() AT TIME ZONE v_tz) AT TIME ZONE v_tz;
  v_depts := public.analytics_department_filter(v_company, _department_id, v_scope);

  RETURN QUERY
  WITH dev AS (
    SELECT d.device_id, NULLIF(lower(btrim(d.username)), '') AS uname, d.last_seen, e.id AS emp, e.full_name, e.department_id AS dept
    FROM public.devices d
    LEFT JOIN public.employee_identities iu
      ON iu.company_id = v_company AND iu.kind = 'username' AND iu.value = lower(btrim(d.username))
    LEFT JOIN public.employee_identities idv
      ON idv.company_id = v_company AND idv.kind = 'device' AND idv.value = lower(d.device_id)
    LEFT JOIN public.employees e ON e.id = COALESCE(iu.employee_id, idv.employee_id)
    WHERE d.company_id = v_company
      AND (v_scope IS NULL OR e.department_id = ANY (v_scope))
      AND (v_depts IS NULL OR e.department_id = ANY (v_depts))
    ORDER BY d.last_seen DESC NULLS LAST
    LIMIT 2000
  )
  SELECT dv.device_id, dv.uname, dv.emp, dv.full_name, dv.dept,
         CASE WHEN dv.last_seen >= now() - interval '3 minutes' THEN 'online' ELSE 'offline' END,
         CASE WHEN dv.last_seen < now() - interval '3 minutes' OR dv.last_seen IS NULL THEN NULL ELSE st.state END,
         CASE WHEN dv.last_seen >= now() - interval '3 minutes'
              THEN CASE WHEN hb.session_start BETWEEN v_now - 30 * 86400 AND v_now THEN to_timestamp(hb.session_start) END
              ELSE dv.last_seen END,
         dv.last_seen,
         au.app,
         CASE WHEN wv.domain IS NOT NULL AND public.browser_matches_app(wv.browser, au.app) THEN wv.domain END,
         COALESCE(td.work_related, 0), COALESCE(td.active, 0)
  FROM dev dv
  LEFT JOIN LATERAL (
    SELECT CASE WHEN jsonb_typeof(e.data -> 'session_start') = 'number' THEN (e.data ->> 'session_start')::numeric::bigint END AS session_start
    FROM public.events e
    WHERE e.company_id = v_company AND e.device_id = dv.device_id AND e.type = 'heartbeat' AND e.ts <= v_now + 300
    ORDER BY e.ts DESC LIMIT 1) hb ON true
  LEFT JOIN LATERAL (
    SELECT e.ts, lower(f.app) AS app
    FROM public.events e CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
    WHERE e.company_id = v_company AND e.device_id = dv.device_id AND e.type = 'app_usage'
      AND e.ts >= v_now - 86400 AND e.ts <= v_now + 300
    ORDER BY e.ts DESC LIMIT 1) au ON true
  LEFT JOIN LATERAL (
    SELECT regexp_replace(f.domain, '^www\.', '') AS domain, e.data ->> 'browser' AS browser
    FROM public.events e CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
    WHERE e.company_id = v_company AND e.device_id = dv.device_id AND e.type = 'web_activity'
      AND COALESCE(e.data ->> 'action', 'page_visit') = 'page_visit'
      AND au.ts IS NOT NULL AND e.ts >= au.ts AND e.ts <= v_now + 300
    ORDER BY e.ts DESC LIMIT 1) wv ON true
  LEFT JOIN LATERAL (
    SELECT CASE
             WHEN e.type = 'idle' AND e.data ->> 'state' = 'idle' THEN 'idle'
             WHEN e.type = 'lock' THEN 'away'
             WHEN e.type = 'session' AND e.data ->> 'action' = 'logout' THEN 'off'
             ELSE 'active' END AS state
    FROM public.events e
    WHERE e.company_id = v_company AND e.device_id = dv.device_id
      AND e.type IN ('app_usage', 'idle', 'lock', 'unlock', 'session')
      AND e.ts >= v_now - 7 * 86400 AND e.ts <= v_now + 300
    ORDER BY e.ts DESC LIMIT 1) st ON true
  LEFT JOIN LATERAL (
    SELECT sum(h.active_seconds)::bigint AS active,
           COALESCE(sum(h.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) IN ('productive', 'neutral')), 0)::bigint AS work_related
    FROM public.activity_hourly h
    JOIN public.activity_items i ON i.id = h.item_id
    LEFT JOIN public.department_category_ratings dr ON dr.department_id = dv.dept AND dr.category_key = i.category
    LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = i.category
    WHERE h.company_id = v_company AND h.device_id = dv.device_id AND h.hour >= v_midnight) td ON true
  ORDER BY (dv.last_seen >= now() - interval '3 minutes') DESC, COALESCE(dv.full_name, dv.uname, dv.device_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.live_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_status(uuid) TO authenticated;
