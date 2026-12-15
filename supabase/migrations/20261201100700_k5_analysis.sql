-- K5 (Kickidler gap analysis G11, G12, G13): analysis read APIs and the shared segment function.
-- Rulings in tasks/k5-analysis.md. Forward-only and idempotent.

-- ---------------------------------------------------------------------------
-- 1. Shared segment logic (was inline in rollup_device_range). Active and idle stretches of one
-- device in [_from, _to) (Unix seconds), with the foreground app/site and username. Used by the
-- rollup and by Activity History, so lanes and totals always agree.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.device_segments(_company uuid, _device_id text, _from bigint, _to bigint)
RETURNS TABLE (seg_start bigint, seg_end bigint, seg_app text, seg_domain text, seg_state text, seg_user text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_cap      constant int := 300;
  c_lookback constant int := 7 * 86400;
  v_now  bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  v_from bigint := _from;
  v_to   bigint := _to;
  v_t0   bigint;
  v_app_ts bigint;
  v_app  text;
  v_domain text;
  v_browser text;
  v_state text;
  v_user text;
BEGIN
  IF _company IS NULL OR _device_id IS NULL OR _from IS NULL OR _to IS NULL OR _to <= _from THEN
    RETURN;
  END IF;
  IF _to - _from > 31 * 86400 THEN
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

  RETURN QUERY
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
  )
  SELECT sg.s, sg.e, sg.app, sg.domain, sg.state, sg.uname
  FROM seg sg
  WHERE sg.e > sg.s AND sg.state IN ('active', 'idle')
  ORDER BY sg.s;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.device_segments(uuid, text, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.device_segments(uuid, text, bigint, bigint) TO service_role;

-- rollup_device_range, now built on device_segments().
CREATE OR REPLACE FUNCTION public.rollup_device_range(_company uuid, _device_id text, _from timestamptz, _to timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from bigint;
  v_to   bigint;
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

  DELETE FROM public.activity_hourly h
  WHERE h.company_id = _company AND h.device_id = _device_id
    AND h.hour >= to_timestamp(v_from) AND h.hour < to_timestamp(v_to);
  DELETE FROM public.activity_bounds bd
  WHERE bd.company_id = _company AND bd.device_id = _device_id
    AND bd.hour >= to_timestamp(v_from) AND bd.hour < to_timestamp(v_to);

  WITH seg AS (
    SELECT d.seg_start AS s, d.seg_end AS e, d.seg_app AS app, d.seg_domain AS domain, d.seg_state AS state, d.seg_user AS uname
    FROM public.device_segments(_company, _device_id, v_from, v_to) d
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

-- ---------------------------------------------------------------------------
-- 2. Dashboard: employees and departments also report neutral and idle time (rankings by metric).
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
           max(sm.ident) AS ident, sum(x.act) AS act, sum(x.idl) AS idl, sum(x.prod) AS prod, sum(x.unprod) AS unprod, sum(x.neut) AS neut
    FROM (SELECT b.cur, b.sid, sum(b.act) AS act, sum(b.idl) AS idl,
                 COALESCE(sum(b.act) FILTER (WHERE b.rating = 'productive'), 0) AS prod,
                 COALESCE(sum(b.act) FILTER (WHERE b.rating = 'unproductive'), 0) AS unprod,
                 COALESCE(sum(b.act) FILTER (WHERE b.rating = 'neutral'), 0) AS neut
          FROM b GROUP BY 1, 2) x
    JOIN sm ON sm.sid = x.sid
    GROUP BY x.cur, sm.k
  ),
  subj2 AS (
    SELECT COALESCE(c.emp, p.emp) AS emp, COALESCE(c.name, p.name) AS name, COALESCE(c.dept, p.dept) AS dept,
           COALESCE(c.ident, p.ident) AS ident,
           COALESCE(c.act, 0) AS act, COALESCE(c.prod, 0) AS prod, COALESCE(c.unprod, 0) AS unprod,
           COALESCE(c.neut, 0) AS neut, COALESCE(c.idl, 0) AS idl,
           COALESCE(p.act, 0) AS p_act, COALESCE(p.prod, 0) AS p_prod, COALESCE(p.unprod, 0) AS p_unprod,
           COALESCE(p.neut, 0) AS p_neut, COALESCE(p.idl, 0) AS p_idl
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
               s2.neut AS neutral, s2.idl AS idle,
               s2.p_act AS previous_active, s2.p_prod AS previous_productive, s2.p_unprod AS previous_unproductive,
               s2.p_neut AS previous_neutral, s2.p_idl AS previous_idle
        FROM subj2 s2 WHERE s2.act > 0 OR s2.p_act > 0
        ORDER BY s2.act DESC, 2 LIMIT 500) s), '[]'::jsonb),
    'departments', COALESCE((
      SELECT jsonb_agg(d ORDER BY d.active DESC, d.name) FROM (
        SELECT s2.dept AS department_id, COALESCE(dp.name, 'No department') AS name,
               sum(s2.act) AS active, sum(s2.prod) AS productive, sum(s2.unprod) AS unproductive,
               sum(s2.neut) AS neutral, sum(s2.idl) AS idle,
               sum(s2.p_act) AS previous_active, sum(s2.p_prod) AS previous_productive, sum(s2.p_unprod) AS previous_unproductive,
               sum(s2.p_neut) AS previous_neutral, sum(s2.p_idl) AS previous_idle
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
-- 3. Subjects (agent identities) the caller may see, resolved to employees. Shared helper.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.scoped_subjects(_company uuid, _scope uuid[], _depts uuid[], _employee_ids uuid[])
RETURNS TABLE (sid bigint, device_id text, username text, employee_id uuid, full_name text, department_id uuid, timezone text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id, s.device_id, s.username, e.id, e.full_name, e.department_id, e.timezone
  FROM public.activity_subjects s
  LEFT JOIN public.employee_identities iu
    ON iu.company_id = _company AND iu.kind = 'username' AND iu.value = s.username AND s.username <> ''
  LEFT JOIN public.employee_identities idv
    ON idv.company_id = _company AND idv.kind = 'device' AND idv.value = lower(s.device_id)
  JOIN public.employees e ON e.id = COALESCE(iu.employee_id, idv.employee_id)
  WHERE s.company_id = _company
    AND (_scope IS NULL OR e.department_id = ANY (_scope))
    AND (_depts IS NULL OR e.department_id = ANY (_depts))
    AND (_employee_ids IS NULL OR e.id = ANY (_employee_ids))
$$;
REVOKE EXECUTE ON FUNCTION public.scoped_subjects(uuid, uuid[], uuid[], uuid[]) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Productivity heatmap: local weekday (ISO 1-7) x hour, active and productive seconds.
-- Whole local days [_from, _to), at most 93; bound employees only.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.productivity_heatmap(
  _from date, _to date, _department_id uuid DEFAULT NULL, _employee_ids uuid[] DEFAULT NULL)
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
  v_ctz     text;
  v_depts   uuid[];
  v_result  jsonb;
BEGIN
  IF _from IS NULL OR _to IS NULL OR _to <= _from OR _to - _from > 93 THEN
    RAISE EXCEPTION 'A date range of 1 to 93 days is required' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(_employee_ids), 0) > 200 THEN
    RAISE EXCEPTION 'At most 200 employees per request' USING ERRCODE = '22023';
  END IF;
  SELECT c.timezone INTO v_ctz FROM public.companies c WHERE c.id = v_company;
  v_ctz := COALESCE(v_ctz, 'UTC');
  v_depts := public.analytics_department_filter(v_company, _department_id, v_scope);

  WITH sm AS (SELECT * FROM public.scoped_subjects(v_company, v_scope, v_depts, _employee_ids)),
  h AS (
    SELECT (h.hour AT TIME ZONE COALESCE(sm.timezone, v_ctz)) AS lt, h.active_seconds AS act,
           CASE WHEN COALESCE(dr.rating, ac.rating) = 'productive' THEN h.active_seconds ELSE 0 END AS prod
    FROM public.activity_hourly h
    JOIN sm ON sm.device_id = h.device_id AND sm.username = h.username
    JOIN public.activity_items i ON i.id = h.item_id
    LEFT JOIN public.department_category_ratings dr ON dr.department_id = sm.department_id AND dr.category_key = i.category
    LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = i.category
    WHERE h.company_id = v_company
      AND h.hour >= (_from::timestamp AT TIME ZONE 'UTC') - interval '15 hours'
      AND h.hour < (_to::timestamp AT TIME ZONE 'UTC') + interval '15 hours'
  ),
  cells AS (
    SELECT extract(isodow FROM lt)::int AS dow, extract(hour FROM lt)::int AS hour,
           sum(act)::bigint AS active, sum(prod)::bigint AS productive
    FROM h WHERE lt::date >= _from AND lt::date < _to
    GROUP BY 1, 2
  ),
  hours AS (
    SELECT hour, sum(active) AS active, sum(productive) AS productive FROM cells GROUP BY hour
  )
  SELECT jsonb_build_object(
    'timezone', v_ctz,
    'cells', COALESCE((SELECT jsonb_agg(c ORDER BY c.dow, c.hour) FROM cells c), '[]'::jsonb),
    'best_hour', (SELECT jsonb_build_object('hour', x.hour, 'share', round(100.0 * x.productive / x.active, 1), 'active', x.active)
                  FROM hours x WHERE x.active >= 1800
                  ORDER BY 1.0 * x.productive / x.active DESC, x.active DESC LIMIT 1))
  INTO v_result;
  RETURN v_result;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.productivity_heatmap(date, date, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.productivity_heatmap(date, date, uuid, uuid[]) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Compare up to 8 employees or departments: per company-local day, active/productive/
-- unproductive seconds (daily model).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.productivity_compare(_from date, _to date, _kind text, _ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.analytics_gate();
  v_scope   uuid[] := public.activity_scope_departments();
  v_id      uuid;
  v_result  jsonb := '[]'::jsonb;
  v_series  jsonb;
  v_name    text;
  v_depts   uuid[];
  v_emps    uuid[];
BEGIN
  IF _from IS NULL OR _to IS NULL OR _to <= _from OR _to - _from > 93 THEN
    RAISE EXCEPTION 'A date range of 1 to 93 days is required' USING ERRCODE = '22023';
  END IF;
  IF _kind NOT IN ('employee', 'department') THEN
    RAISE EXCEPTION 'Kind must be employee or department' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(_ids), 0) NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Compare 1 to 8 items' USING ERRCODE = '22023';
  END IF;
  FOREACH v_id IN ARRAY (SELECT ARRAY(SELECT DISTINCT x FROM unnest(_ids) x)) LOOP
    IF _kind = 'employee' THEN
      SELECT e.full_name INTO v_name FROM public.employees e
      WHERE e.id = v_id AND e.company_id = v_company AND (v_scope IS NULL OR e.department_id = ANY (v_scope));
      IF v_name IS NULL THEN
        RAISE EXCEPTION 'Employee not found or outside your scope' USING ERRCODE = '42501';
      END IF;
      v_depts := NULL; v_emps := ARRAY[v_id];
    ELSE
      v_depts := public.analytics_department_filter(v_company, v_id, v_scope);  -- raises if not allowed
      SELECT d.name INTO v_name FROM public.departments d WHERE d.id = v_id;
      v_emps := NULL;
    END IF;
    WITH sm AS (SELECT * FROM public.scoped_subjects(v_company, v_scope, v_depts, v_emps)),
    days AS (
      SELECT d.day, sum(d.active_seconds)::bigint AS active,
             COALESCE(sum(d.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) = 'productive'), 0)::bigint AS productive,
             COALESCE(sum(d.active_seconds) FILTER (WHERE COALESCE(dr.rating, ac.rating) = 'unproductive'), 0)::bigint AS unproductive
      FROM public.activity_daily d
      JOIN sm ON sm.sid = d.subject_id
      JOIN public.activity_items i ON i.id = d.item_id
      LEFT JOIN public.department_category_ratings dr ON dr.department_id = sm.department_id AND dr.category_key = i.category
      LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = i.category
      WHERE d.company_id = v_company AND d.day >= _from AND d.day < _to
      GROUP BY d.day
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object('day', to_char(day, 'YYYY-MM-DD'), 'active', active, 'productive', productive, 'unproductive', unproductive) ORDER BY day), '[]'::jsonb)
    INTO v_series FROM days;
    v_result := v_result || jsonb_build_object('id', v_id, 'name', v_name, 'series', v_series);
    v_name := NULL;
  END LOOP;
  RETURN jsonb_build_object('kind', _kind, 'items', v_result);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.productivity_compare(date, date, text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.productivity_compare(date, date, text, uuid[]) TO authenticated;

-- ---------------------------------------------------------------------------
-- 6. Apps & websites over whole company-local days (daily model), with the previous period.
--   _kind: 'app' (grouped by app), 'domain' (by website), 'all' (per app/site item)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apps_websites(
  _from date, _to date, _department_id uuid DEFAULT NULL, _kind text DEFAULT 'all',
  _category text DEFAULT NULL, _rating text DEFAULT NULL)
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
  v_depts   uuid[];
  v_prev    date;
  v_result  jsonb;
BEGIN
  IF _from IS NULL OR _to IS NULL OR _to <= _from OR _to - _from > 366 THEN
    RAISE EXCEPTION 'A date range of 1 to 366 days is required' USING ERRCODE = '22023';
  END IF;
  IF _kind NOT IN ('app', 'domain', 'all') THEN
    RAISE EXCEPTION 'Kind must be app, domain or all' USING ERRCODE = '22023';
  END IF;
  IF _rating IS NOT NULL AND _rating NOT IN ('productive', 'neutral', 'unproductive', 'undefined') THEN
    RAISE EXCEPTION 'Unknown rating' USING ERRCODE = '22023';
  END IF;
  v_depts := public.analytics_department_filter(v_company, _department_id, v_scope);
  v_prev := _from - (_to - _from);

  WITH sm AS (SELECT * FROM public.scoped_subjects(v_company, v_scope, v_depts, NULL)),
  it AS (
    SELECT (d.day >= _from) AS cur, d.item_id, sm.employee_id, sum(d.active_seconds)::bigint AS act
    FROM public.activity_daily d JOIN sm ON sm.sid = d.subject_id
    WHERE d.company_id = v_company AND d.day >= v_prev AND d.day < _to
    GROUP BY 1, 2, 3
  ),
  rows AS (
    SELECT it.cur, it.act, it.employee_id, i.app, i.domain, i.category, COALESCE(ac.rating, 'undefined') AS rating
    FROM it JOIN public.activity_items i ON i.id = it.item_id
    LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = i.category
  ),
  filtered AS (
    SELECT * FROM rows r
    WHERE (_category IS NULL OR r.category = _category) AND (_rating IS NULL OR r.rating = _rating)
      AND (_kind <> 'domain' OR r.domain <> '')
  ),
  grouped AS (
    SELECT CASE _kind WHEN 'app' THEN f.app WHEN 'domain' THEN f.domain ELSE f.app || '|' || f.domain END AS k,
           max(CASE _kind WHEN 'domain' THEN f.domain ELSE f.app END) AS name,
           max(CASE WHEN _kind = 'all' THEN f.domain END) AS domain,
           (array_agg(f.category ORDER BY f.cur DESC, f.act DESC))[1] AS category,
           (array_agg(f.rating ORDER BY f.cur DESC, f.act DESC))[1] AS rating,
           COALESCE(sum(f.act) FILTER (WHERE f.cur), 0) AS active,
           COALESCE(sum(f.act) FILTER (WHERE NOT f.cur), 0) AS previous_active,
           count(DISTINCT f.employee_id) FILTER (WHERE f.cur AND f.act > 0) AS people
    FROM filtered f GROUP BY 1
  )
  SELECT jsonb_build_object(
    'totals', (SELECT jsonb_build_object(
        'active', COALESCE(sum(act) FILTER (WHERE cur), 0), 'previous_active', COALESCE(sum(act) FILTER (WHERE NOT cur), 0),
        'ai', COALESCE(sum(act) FILTER (WHERE cur AND category = 'ai_platforms'), 0),
        'previous_ai', COALESCE(sum(act) FILTER (WHERE NOT cur AND category = 'ai_platforms'), 0),
        'uncategorized', COALESCE(sum(act) FILTER (WHERE cur AND category = 'uncategorized'), 0)) FROM rows),
    'categories', COALESCE((SELECT jsonb_agg(c ORDER BY c.active DESC, c.key) FROM (
        SELECT r.category AS key, COALESCE(max(ac.label), r.category) AS label, max(r.rating) AS rating,
               COALESCE(sum(r.act) FILTER (WHERE r.cur), 0) AS active, COALESCE(sum(r.act) FILTER (WHERE NOT r.cur), 0) AS previous_active
        FROM rows r LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = r.category
        GROUP BY r.category HAVING COALESCE(sum(r.act) FILTER (WHERE r.cur), 0) > 0) c), '[]'::jsonb),
    'items', COALESCE((SELECT jsonb_agg(g ORDER BY g.active DESC, g.name) FROM (
        SELECT name, domain, category, rating, active, previous_active, people FROM grouped
        WHERE active > 0 AND name <> '' ORDER BY active DESC, name LIMIT 500) g), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.apps_websites(date, date, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apps_websites(date, date, uuid, text, text, text) TO authenticated;

-- "Waiting for categorisation": uncategorised apps/sites used in the last _days, most used first.
CREATE OR REPLACE FUNCTION public.uncategorized_items(_days integer DEFAULT 30)
RETURNS TABLE (item_id bigint, app text, domain text, active_seconds bigint, people bigint, first_seen timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_company uuid := public.analytics_gate();
  v_since date := current_date - LEAST(GREATEST(COALESCE(_days, 30), 1), 366);
BEGIN
  IF NOT public.has_any_role(ARRAY['admin', 'analyst']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT i.id, i.app, i.domain, sum(d.active_seconds)::bigint, count(DISTINCT d.subject_id), i.first_seen
  FROM public.activity_items i
  JOIN public.activity_daily d ON d.item_id = i.id AND d.company_id = v_company AND d.day >= v_since
  WHERE i.company_id = v_company AND i.category = 'uncategorized'
  GROUP BY i.id
  HAVING sum(d.active_seconds) > 0
  ORDER BY 4 DESC
  LIMIT 200;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.uncategorized_items(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.uncategorized_items(integer) TO authenticated;

-- Categorise items by creating (or updating) a classification rule per item: the website and its
-- subdomains for items with a domain, otherwise the exact app name. Priority 50. Admin only.
CREATE OR REPLACE FUNCTION public.categorize_items(_item_ids bigint[], _category text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  it record;
  v_kind text;
  v_match text;
  v_pattern text;
  v_n int := 0;
BEGIN
  IF v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(cardinality(_item_ids), 0) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Choose 1 to 200 items' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.activity_categories c WHERE c.company_id = v_company AND c.key = _category) THEN
    RAISE EXCEPTION 'Unknown category' USING ERRCODE = '22023';
  END IF;
  FOR it IN SELECT DISTINCT i.app, i.domain FROM public.activity_items i
            WHERE i.id = ANY (_item_ids) AND i.company_id = v_company LOOP
    IF it.domain <> '' THEN
      v_kind := 'domain'; v_match := 'domain_suffix'; v_pattern := it.domain;
    ELSIF it.app <> '' THEN
      v_kind := 'app'; v_match := 'exact'; v_pattern := it.app;
    ELSE
      CONTINUE;
    END IF;
    UPDATE public.classification_rules r SET category = _category, priority = LEAST(r.priority, 50), enabled = true
    WHERE r.company_id = v_company AND r.kind = v_kind AND r.match_type = v_match AND lower(r.pattern) = lower(v_pattern);
    IF NOT FOUND THEN
      INSERT INTO public.classification_rules (company_id, kind, match_type, pattern, category, priority)
      VALUES (v_company, v_kind, v_match, left(v_pattern, 256), _category, 50);
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.categorize_items(bigint[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.categorize_items(bigint[], text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Activity history: lanes of merged active/idle segments for one local calendar day, per
-- employee (paged, <= 25 per call). _app filters segments whose app or site contains the text.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activity_lanes(
  _day date, _department_id uuid DEFAULT NULL, _employee_ids uuid[] DEFAULT NULL, _app text DEFAULT NULL,
  _offset integer DEFAULT 0, _limit integer DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.analytics_gate();
  v_scope   uuid[] := public.activity_scope_departments();
  v_ctz     text;
  v_depts   uuid[];
  v_limit   int := LEAST(GREATEST(COALESCE(_limit, 25), 1), 25);
  v_offset  int := GREATEST(COALESCE(_offset, 0), 0);
  v_app     text := NULLIF(btrim(lower(COALESCE(_app, ''))), '');
  v_total   int;
  v_result  jsonb;
BEGIN
  IF _day IS NULL OR _day > current_date + 1 OR _day < current_date - 400 THEN
    RAISE EXCEPTION 'A day within the last 400 days is required' USING ERRCODE = '22023';
  END IF;
  IF v_app IS NOT NULL AND length(v_app) > 100 THEN
    RAISE EXCEPTION 'App filter must be at most 100 characters' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(_employee_ids), 0) > 200 THEN
    RAISE EXCEPTION 'At most 200 employees per request' USING ERRCODE = '22023';
  END IF;
  SELECT c.timezone INTO v_ctz FROM public.companies c WHERE c.id = v_company;
  v_ctz := COALESCE(v_ctz, 'UTC');
  v_depts := public.analytics_department_filter(v_company, _department_id, v_scope);
  v_app := CASE WHEN v_app IS NULL THEN NULL ELSE '%' || public.like_escape(v_app) || '%' END;

  SELECT count(*) INTO v_total FROM public.employees e
  WHERE e.company_id = v_company AND e.status = 'active'
    AND (v_scope IS NULL OR e.department_id = ANY (v_scope))
    AND (v_depts IS NULL OR e.department_id = ANY (v_depts))
    AND (_employee_ids IS NULL OR e.id = ANY (_employee_ids));

  WITH page AS (
    SELECT e.id, e.full_name, e.department_id, COALESCE(e.timezone, v_ctz) AS tz
    FROM public.employees e
    WHERE e.company_id = v_company AND e.status = 'active'
      AND (v_scope IS NULL OR e.department_id = ANY (v_scope))
      AND (v_depts IS NULL OR e.department_id = ANY (v_depts))
      AND (_employee_ids IS NULL OR e.id = ANY (_employee_ids))
    ORDER BY e.full_name, e.id
    OFFSET v_offset LIMIT v_limit
  ),
  win AS (
    SELECT p.*, extract(epoch FROM (_day::timestamp AT TIME ZONE p.tz))::bigint AS w_from,
           extract(epoch FROM ((_day + 1)::timestamp AT TIME ZONE p.tz))::bigint AS w_to
    FROM page p
  ),
  subj AS (
    SELECT w.id AS emp, s.device_id, s.username
    FROM win w
    JOIN public.scoped_subjects(v_company, v_scope, NULL, ARRAY(SELECT id FROM page)) s ON s.employee_id = w.id
  ),
  seg AS (
    SELECT w.id AS emp, ds.seg_start AS s, ds.seg_end AS e, ds.seg_state AS state, ds.seg_app AS app, ds.seg_domain AS domain
    FROM win w
    JOIN subj sb ON sb.emp = w.id
    CROSS JOIN LATERAL public.device_segments(v_company, sb.device_id, w.w_from, w.w_to) ds
    WHERE ds.seg_user = sb.username
  ),
  marked AS (
    SELECT sg.*, CASE WHEN lag(sg.e) OVER w2 >= sg.s - 1 AND lag(sg.app) OVER w2 = sg.app
                       AND lag(sg.domain) OVER w2 = sg.domain AND lag(sg.state) OVER w2 = sg.state THEN 0 ELSE 1 END AS brk
    FROM seg sg
    WINDOW w2 AS (PARTITION BY sg.emp ORDER BY sg.s, sg.e)
  ),
  runs AS (
    SELECT m.*, sum(m.brk) OVER (PARTITION BY m.emp ORDER BY m.s, m.e) AS grp FROM marked m
  ),
  merged AS (
    SELECT r.emp, r.grp, min(r.s) AS s, max(r.e) AS e, max(r.state) AS state, max(r.app) AS app, max(r.domain) AS domain
    FROM runs r GROUP BY r.emp, r.grp
  ),
  rated AS (
    SELECT m.*, i.category, COALESCE(dr.rating, ac.rating) AS rating
    FROM merged m
    JOIN win w ON w.id = m.emp
    LEFT JOIN public.activity_items i ON i.company_id = v_company AND i.app = m.app AND i.domain = m.domain
    LEFT JOIN public.department_category_ratings dr ON dr.department_id = w.department_id AND dr.category_key = i.category
    LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = i.category
    WHERE v_app IS NULL OR m.app LIKE v_app ESCAPE '\' OR m.domain LIKE v_app ESCAPE '\'
  )
  SELECT jsonb_build_object(
    'day', _day, 'total', v_total, 'offset', v_offset, 'limit', v_limit,
    'employees', COALESCE((SELECT jsonb_agg(x ORDER BY x.name, x.employee_id) FROM (
      SELECT w.id AS employee_id, w.full_name AS name, w.department_id, w.tz AS timezone, w.w_from AS day_start,
             COALESCE((SELECT sum(r.e - r.s) FROM rated r WHERE r.emp = w.id AND r.state = 'active'), 0) AS active,
             COALESCE((SELECT sum(r.e - r.s) FROM rated r WHERE r.emp = w.id AND r.state = 'idle'), 0) AS idle,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('s', r.s, 'e', r.e, 'state', r.state, 'app', r.app, 'domain', r.domain,
                                                           'category', r.category, 'rating', r.rating) ORDER BY r.s)
                       FROM (SELECT * FROM rated r2 WHERE r2.emp = w.id ORDER BY r2.s LIMIT 2000) r), '[]'::jsonb) AS segments
      FROM win w) x), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.activity_lanes(date, uuid, uuid[], text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activity_lanes(date, uuid, uuid[], text, integer, integer) TO authenticated;
