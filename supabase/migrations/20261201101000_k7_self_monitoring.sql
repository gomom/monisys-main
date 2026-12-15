-- K7 (Kickidler gap analysis G17, G22): self-monitoring portal for employees, and closing raw-data
-- read access to staff roles only. Rulings in tasks/k7-self-monitoring.md. Forward-only, idempotent.

-- ---------------------------------------------------------------------------
-- 1. Staff gate for raw monitoring data
-- ---------------------------------------------------------------------------
-- True for an approved profile with a staff role in its own company. Accounts with no role, the
-- employee role only, or a pending/denied profile get false (fail closed).
CREATE OR REPLACE FUNCTION public.can_view_monitoring()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.has_any_role(ARRAY['admin', 'manager', 'viewer', 'analyst', 'auditor']::public.app_role[])
$$;
REVOKE EXECUTE ON FUNCTION public.can_view_monitoring() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_monitoring() TO authenticated, service_role;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('events', 'Company members can view events'),
      ('alerts', 'Company members can view alerts'),
      ('sessions', 'Company members can view sessions'),
      ('devices', 'Company members can view devices'),
      ('usb_events', 'Company members can view usb_events'),
      ('activity_items', 'Company members read activity_items')) v(tbl, pol) LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.pol, r.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Staff read ' || r.tbl, r.tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated
                    USING (company_id = public.get_user_company_id(auth.uid()) AND public.can_view_monitoring())',
                   'Staff read ' || r.tbl, r.tbl);
  END LOOP;
END $$;

-- Profiles: own row always; colleagues only for staff; unassigned sign-ups for admins (unchanged).
DROP POLICY IF EXISTS "Users can view company profiles" ON public.profiles;
CREATE POLICY "Users can view company profiles" ON public.profiles FOR SELECT TO authenticated
  USING (user_id = auth.uid()
         OR (company_id = public.get_user_company_id(auth.uid()) AND public.can_view_monitoring())
         OR (company_id IS NULL AND public.has_role(auth.uid(), 'admin'::public.app_role)));

-- ---------------------------------------------------------------------------
-- 2. The caller's own employee record
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_employee_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.id
  FROM public.employees e
  JOIN public.profiles p ON p.user_id = auth.uid() AND p.status = 'approved' AND p.company_id = e.company_id
  WHERE auth.uid() IS NOT NULL AND e.user_id = auth.uid() AND e.status = 'active'
  LIMIT 1
$$;
REVOKE EXECUTE ON FUNCTION public.my_employee_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_employee_id() TO authenticated;

-- Profile for the portal header; NULL when the account is not linked (the console then hides the page).
CREATE OR REPLACE FUNCTION public.my_profile()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('employee_id', e.id, 'name', e.full_name, 'title', e.title, 'department', d.name,
           'timezone', COALESCE(e.timezone, c.timezone, 'UTC'), 'company_timezone', COALESCE(c.timezone, 'UTC'),
           'week_start', c.week_start)
  FROM public.employees e
  JOIN public.companies c ON c.id = e.company_id
  LEFT JOIN public.departments d ON d.id = e.department_id
  WHERE e.id = public.my_employee_id()
$$;
REVOKE EXECUTE ON FUNCTION public.my_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_profile() TO authenticated;

-- Common checks for the my_* functions: linked account and a valid license. Returns the company.
CREATE OR REPLACE FUNCTION public.my_gate(OUT company_id uuid, OUT employee_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  employee_id := public.my_employee_id();
  IF employee_id IS NULL THEN
    RAISE EXCEPTION 'Your account is not linked to an employee' USING ERRCODE = '42501';
  END IF;
  IF NOT public.current_user_license_valid() THEN
    RAISE EXCEPTION 'License inactive' USING ERRCODE = '42501';
  END IF;
  SELECT e.company_id INTO company_id FROM public.employees e WHERE e.id = employee_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.my_gate() FROM PUBLIC, anon, authenticated;

-- Own records in K3 tables.
DROP POLICY IF EXISTS "Employees read own record" ON public.employees;
CREATE POLICY "Employees read own record" ON public.employees FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND id = public.my_employee_id());
DROP POLICY IF EXISTS "Employees read own offline activity" ON public.offline_activities;
CREATE POLICY "Employees read own offline activity" ON public.offline_activities FOR SELECT TO authenticated
  USING (employee_id = public.my_employee_id());
DROP POLICY IF EXISTS "Employees request own offline activity" ON public.offline_activities;
CREATE POLICY "Employees request own offline activity" ON public.offline_activities FOR INSERT TO authenticated
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND employee_id = public.my_employee_id());
DROP POLICY IF EXISTS "Employees read own time off" ON public.employee_time_off;
CREATE POLICY "Employees read own time off" ON public.employee_time_off FOR SELECT TO authenticated
  USING (employee_id = public.my_employee_id());

-- Nobody decides on an entry about themselves (in addition to "not the author").
CREATE OR REPLACE FUNCTION public.decide_offline_activity(_id uuid, _approve boolean, _note text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE r public.offline_activities%ROWTYPE;
BEGIN
  IF _id IS NULL OR _approve IS NULL THEN
    RAISE EXCEPTION 'id and decision are required' USING ERRCODE = '22023';
  END IF;
  IF _note IS NOT NULL AND length(_note) > 300 THEN
    RAISE EXCEPTION 'Note must be at most 300 characters' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO r FROM public.offline_activities o WHERE o.id = _id FOR UPDATE;
  IF NOT FOUND OR r.company_id IS DISTINCT FROM public.get_user_company_id(auth.uid())
     OR NOT public.can_manage_employee(r.employee_id) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF r.created_by = auth.uid() THEN
    RAISE EXCEPTION 'Another admin or manager must decide on an entry you recorded' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.employees e WHERE e.id = r.employee_id AND e.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Another admin or manager must decide on your own offline activity' USING ERRCODE = '42501';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION 'Already %', r.status USING ERRCODE = 'PT409';
  END IF;
  PERFORM set_config('monisys.offline_decision', 'on', true);
  UPDATE public.offline_activities
     SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END,
         decided_by = auth.uid(), decided_at = now(), decision_note = NULLIF(btrim(_note), '')
   WHERE id = _id;
  PERFORM set_config('monisys.offline_decision', 'off', true);
  RETURN CASE WHEN _approve THEN 'approved' ELSE 'rejected' END;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.decide_offline_activity(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_offline_activity(uuid, boolean, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Activity History: internal core (no access checks) + the access-checked wrapper
-- ---------------------------------------------------------------------------
-- _app_like: a LIKE pattern (already escaped) or NULL. Callers validate everything else.
CREATE OR REPLACE FUNCTION public.activity_lanes_core(
  _company uuid, _scope uuid[], _day date, _depts uuid[], _employee_ids uuid[], _app_like text,
  _offset integer, _limit integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := _company;
  v_scope   uuid[] := _scope;
  v_depts   uuid[] := _depts;
  v_app     text := _app_like;
  v_ctz     text;
  v_limit   int := LEAST(GREATEST(COALESCE(_limit, 25), 1), 25);
  v_offset  int := GREATEST(COALESCE(_offset, 0), 0);
  v_total   int;
  v_result  jsonb;
BEGIN
  SELECT c.timezone INTO v_ctz FROM public.companies c WHERE c.id = v_company;
  v_ctz := COALESCE(v_ctz, 'UTC');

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
REVOKE EXECUTE ON FUNCTION public.activity_lanes_core(uuid, uuid[], date, uuid[], uuid[], text, integer, integer) FROM PUBLIC, anon, authenticated;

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
  v_app     text := NULLIF(btrim(lower(COALESCE(_app, ''))), '');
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
  RETURN public.activity_lanes_core(v_company, v_scope, _day,
    public.analytics_department_filter(v_company, _department_id, v_scope), _employee_ids,
    CASE WHEN v_app IS NULL THEN NULL ELSE '%' || public.like_escape(v_app) || '%' END, _offset, _limit);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.activity_lanes(date, uuid, uuid[], text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activity_lanes(date, uuid, uuid[], text, integer, integer) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Portal reads (own data only; no employee parameter)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_day(_day date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  g record;
  v_att jsonb;
  v_lane jsonb;
BEGIN
  SELECT * INTO g FROM public.my_gate();
  IF _day IS NULL OR _day > current_date + 1 OR _day < current_date - 400 THEN
    RAISE EXCEPTION 'A day within the last 400 days is required' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object(
           'day_type', a.day_type, 'schedule_name', a.schedule_name, 'time_off_kind', a.time_off_kind, 'calendar_name', a.calendar_name,
           'scheduled_start', a.scheduled_start, 'scheduled_end', a.scheduled_end, 'scheduled_seconds', a.scheduled_seconds,
           'first_activity', a.first_activity, 'last_activity', a.last_activity, 'at_work_seconds', a.at_work_seconds,
           'active_seconds', a.active_seconds, 'idle_seconds', a.idle_seconds, 'productive_seconds', a.productive_seconds,
           'neutral_seconds', a.neutral_seconds, 'unproductive_seconds', a.unproductive_seconds, 'offline_seconds', a.offline_seconds,
           'late_seconds', a.late_seconds, 'early_seconds', a.early_seconds, 'absent', a.absent)
  INTO v_att
  FROM public.attendance_days_core(g.company_id, NULL, NULL, _day, _day + 1, ARRAY[g.employee_id], true) a
  LIMIT 1;
  v_lane := public.activity_lanes_core(g.company_id, NULL, _day, NULL, ARRAY[g.employee_id], NULL, 0, 1) -> 'employees' -> 0;
  RETURN jsonb_build_object(
    'day', _day,
    'timezone', COALESCE(v_lane ->> 'timezone', (SELECT COALESCE(e.timezone, c.timezone, 'UTC') FROM public.employees e
                                                  JOIN public.companies c ON c.id = e.company_id WHERE e.id = g.employee_id)),
    'day_start', v_lane -> 'day_start',
    'day_end', extract(epoch FROM ((_day + 1)::timestamp AT TIME ZONE COALESCE(v_lane ->> 'timezone', 'UTC')))::bigint,
    'active', COALESCE((v_lane ->> 'active')::bigint, 0),
    'idle', COALESCE((v_lane ->> 'idle')::bigint, 0),
    'segments', COALESCE(v_lane -> 'segments', '[]'::jsonb),
    'attendance', v_att);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.my_day(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_day(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.my_period(_from date, _to date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE g record;
BEGIN
  SELECT * INTO g FROM public.my_gate();
  IF _from IS NULL OR _to IS NULL OR _to <= _from OR _to - _from > 93 THEN
    RAISE EXCEPTION 'The period must be 1 to 93 days' USING ERRCODE = '22023';
  END IF;
  IF _from < current_date - 400 OR _to > current_date + 2 THEN
    RAISE EXCEPTION 'The period must be within the last 400 days' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('from', _from, 'to', _to, 'days', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'day', a.day, 'day_type', a.day_type, 'time_off_kind', a.time_off_kind,
             'scheduled_seconds', a.scheduled_seconds, 'first_activity', a.first_activity, 'last_activity', a.last_activity,
             'at_work_seconds', a.at_work_seconds, 'active_seconds', a.active_seconds, 'idle_seconds', a.idle_seconds,
             'productive_seconds', a.productive_seconds, 'neutral_seconds', a.neutral_seconds,
             'unproductive_seconds', a.unproductive_seconds, 'offline_seconds', a.offline_seconds,
             'late_seconds', a.late_seconds, 'early_seconds', a.early_seconds, 'absent', a.absent) ORDER BY a.day)
    FROM public.attendance_days_core(g.company_id, NULL, NULL, _from, _to, ARRAY[g.employee_id], true) a), '[]'::jsonb));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.my_period(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_period(date, date) TO authenticated;
