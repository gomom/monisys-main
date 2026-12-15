-- K3 (Kickidler gap analysis G6, G8): work schedules with breaks and tolerances, assignments,
-- company calendar, time off and offline activity (two-person approval). Rulings in
-- tasks/k3-attendance.md. Forward-only and idempotent.

-- ---------------------------------------------------------------------------
-- Attendance day start (whole hour, company time zone): 0 = midnight. Night-shift companies use
-- e.g. 12 so a 22:00-06:00 shift belongs to one attendance day.
-- ---------------------------------------------------------------------------
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS attendance_day_start smallint NOT NULL DEFAULT 0;
ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_attendance_day_start_check;
ALTER TABLE public.companies ADD CONSTRAINT companies_attendance_day_start_check CHECK (attendance_day_start BETWEEN 0 AND 23);

-- Seconds from the attendance day start to a wall-clock time, in [0, 86400).
CREATE OR REPLACE FUNCTION public.seconds_after_day_start(_t time, _day_start smallint)
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT ((extract(epoch FROM _t)::int - _day_start * 3600) % 86400 + 86400) % 86400
$$;

-- Breaks: at most 6, each {"start":"HH:MM","end":"HH:MM"} with start < end (no break across midnight).
CREATE OR REPLACE FUNCTION public.schedule_breaks_valid(_breaks jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT jsonb_typeof(_breaks) = 'array' AND jsonb_array_length(_breaks) <= 6
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(_breaks) b
       WHERE jsonb_typeof(b) <> 'object'
          OR (SELECT count(*) FROM jsonb_object_keys(b)) <> 2
          OR NOT (b ? 'start' AND b ? 'end')
          OR jsonb_typeof(b -> 'start') <> 'string' OR jsonb_typeof(b -> 'end') <> 'string'
          OR (b ->> 'start') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          OR (b ->> 'end') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          OR (b ->> 'start') >= (b ->> 'end'))
$$;

-- ---------------------------------------------------------------------------
-- Schedules
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.work_schedules (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name                text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  workdays            smallint[] NOT NULL DEFAULT '{1,2,3,4,5}'  -- ISO weekdays, 1 = Monday ... 7 = Sunday
                      CHECK (workdays <@ '{1,2,3,4,5,6,7}'::smallint[] AND array_position(workdays, NULL) IS NULL),
  start_time          time NOT NULL,
  end_time            time NOT NULL,          -- end <= start: the shift ends the next day
  breaks              jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (public.schedule_breaks_valid(breaks)),
  late_tolerance_min  integer NOT NULL DEFAULT 15 CHECK (late_tolerance_min BETWEEN 0 AND 240),
  early_tolerance_min integer NOT NULL DEFAULT 15 CHECK (early_tolerance_min BETWEEN 0 AND 240),
  is_default          boolean NOT NULL DEFAULT false,
  source_shift_id     uuid UNIQUE,            -- set when copied from the legacy shifts table
  created_by          uuid DEFAULT auth.uid(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (start_time <> end_time),
  CHECK (date_trunc('minute', start_time) = start_time AND date_trunc('minute', end_time) = end_time)
);
CREATE UNIQUE INDEX IF NOT EXISTS work_schedules_one_default ON public.work_schedules (company_id) WHERE is_default;
CREATE UNIQUE INDEX IF NOT EXISTS work_schedules_company_name ON public.work_schedules (company_id, lower(name));

-- Shift length in seconds (overnight aware) and the scheduled seconds after breaks inside it.
CREATE OR REPLACE FUNCTION public.schedule_shift_seconds(_start time, _end time)
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT ((extract(epoch FROM _end)::int - extract(epoch FROM _start)::int) % 86400 + 86400) % 86400
$$;

CREATE OR REPLACE FUNCTION public.schedule_break_seconds(_start time, _breaks jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT COALESCE(sum(extract(epoch FROM ((b ->> 'end')::time - (b ->> 'start')::time))::int), 0)::int
  FROM jsonb_array_elements(COALESCE(_breaks, '[]'::jsonb)) b
$$;

CREATE OR REPLACE FUNCTION public.work_schedules_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_len int := public.schedule_shift_seconds(NEW.start_time, NEW.end_time);
  v_day_start smallint;
  b jsonb;
  v_off_s int;
  v_off_e int;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'A schedule cannot move to another company' USING ERRCODE = '22023';
  END IF;
  NEW.name := btrim(NEW.name);
  IF NOT public.schedule_breaks_valid(NEW.breaks) THEN
    RAISE EXCEPTION 'Breaks must be a list of at most 6 {"start":"HH:MM","end":"HH:MM"} with start before end' USING ERRCODE = '22023';
  END IF;
  SELECT ARRAY(SELECT DISTINCT x FROM unnest(NEW.workdays) x ORDER BY x) INTO NEW.workdays;
  IF v_len > 16 * 3600 THEN
    RAISE EXCEPTION 'A shift can be at most 16 hours long' USING ERRCODE = '22023';
  END IF;
  -- The shift must fit inside one attendance day.
  SELECT c.attendance_day_start INTO v_day_start FROM public.companies c WHERE c.id = NEW.company_id;
  IF public.seconds_after_day_start(NEW.start_time, COALESCE(v_day_start, 0)::smallint) + v_len > 86400 THEN
    RAISE EXCEPTION 'The shift crosses the attendance day start (%:00); change the company attendance day start for night shifts',
      COALESCE(v_day_start, 0) USING ERRCODE = '22023';
  END IF;
  -- Breaks must lie inside the shift.
  FOR b IN SELECT * FROM jsonb_array_elements(NEW.breaks) LOOP
    v_off_s := public.schedule_shift_seconds(NEW.start_time, (b ->> 'start')::time);
    v_off_e := v_off_s + extract(epoch FROM ((b ->> 'end')::time - (b ->> 'start')::time))::int;
    IF v_off_e > v_len THEN
      RAISE EXCEPTION 'Break %-% is outside the shift', b ->> 'start', b ->> 'end' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.work_schedules_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS work_schedules_guard ON public.work_schedules;
CREATE TRIGGER work_schedules_guard BEFORE INSERT OR UPDATE ON public.work_schedules
  FOR EACH ROW EXECUTE FUNCTION public.work_schedules_guard();

-- Changing the attendance day start must keep every existing shift inside a day.
CREATE OR REPLACE FUNCTION public.companies_check_day_start()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.attendance_day_start IS DISTINCT FROM OLD.attendance_day_start AND EXISTS (
       SELECT 1 FROM public.work_schedules s
       WHERE s.company_id = NEW.id
         AND public.seconds_after_day_start(s.start_time, NEW.attendance_day_start)
             + public.schedule_shift_seconds(s.start_time, s.end_time) > 86400) THEN
    RAISE EXCEPTION 'A schedule would cross the new attendance day start' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.companies_check_day_start() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS companies_check_day_start ON public.companies;
CREATE TRIGGER companies_check_day_start BEFORE UPDATE OF attendance_day_start ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.companies_check_day_start();

-- ---------------------------------------------------------------------------
-- Assignments: employee or department, for a date range. No overlaps per target.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.work_schedule_assignments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  schedule_id uuid NOT NULL REFERENCES public.work_schedules(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('employee', 'department')),
  target_id   uuid NOT NULL,
  valid_from  date NOT NULL DEFAULT '2000-01-01',
  valid_to    date,
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX IF NOT EXISTS work_schedule_assignments_target_idx ON public.work_schedule_assignments (company_id, target_type, target_id);

CREATE OR REPLACE FUNCTION public.work_schedule_assignments_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.work_schedules s WHERE s.id = NEW.schedule_id AND s.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Schedule must belong to the same company' USING ERRCODE = '22023';
  END IF;
  IF NEW.target_type = 'employee' AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = NEW.target_id AND e.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Employee must belong to the same company' USING ERRCODE = '22023';
  END IF;
  IF NEW.target_type = 'department' AND NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = NEW.target_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Department must belong to the same company' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('schedule_assign:' || NEW.target_id::text, 0));
  IF EXISTS (
       SELECT 1 FROM public.work_schedule_assignments a
       WHERE a.company_id = NEW.company_id AND a.target_type = NEW.target_type AND a.target_id = NEW.target_id
         AND a.id <> NEW.id
         AND daterange(a.valid_from, a.valid_to, '[]') && daterange(NEW.valid_from, NEW.valid_to, '[]')) THEN
    RAISE EXCEPTION 'This % already has a schedule in that period', NEW.target_type USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.work_schedule_assignments_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS work_schedule_assignments_guard ON public.work_schedule_assignments;
CREATE TRIGGER work_schedule_assignments_guard BEFORE INSERT OR UPDATE ON public.work_schedule_assignments
  FOR EACH ROW EXECUTE FUNCTION public.work_schedule_assignments_guard();

-- ---------------------------------------------------------------------------
-- Company calendar: holidays, transferred workdays, short days (earlier end).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.work_calendar_days (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  day        date NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('holiday', 'workday', 'short_day')),
  name       text CHECK (name IS NULL OR length(name) <= 80),
  end_time   time,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, day),
  CHECK ((kind = 'short_day') = (end_time IS NOT NULL))
);

-- ---------------------------------------------------------------------------
-- Time off (whole days) and offline activity (time worked away from the computer).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employee_time_off (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('vacation', 'sick', 'business_trip', 'other')),
  note        text CHECK (note IS NULL OR length(note) <= 300),
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date AND end_date - start_date <= 366)
);
CREATE INDEX IF NOT EXISTS employee_time_off_emp_idx ON public.employee_time_off (employee_id, start_date);

CREATE TABLE IF NOT EXISTS public.offline_activities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id   uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  start_at      timestamptz NOT NULL,
  end_at        timestamptz NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('meeting', 'call', 'field_work', 'training', 'other')),
  note          text NOT NULL CHECK (length(btrim(note)) BETWEEN 3 AND 500),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_by    uuid DEFAULT auth.uid(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 300),
  CHECK (end_at > start_at AND end_at - start_at <= interval '16 hours'),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX IF NOT EXISTS offline_activities_emp_idx ON public.offline_activities (employee_id, start_at);
CREATE INDEX IF NOT EXISTS offline_activities_pending_idx ON public.offline_activities (company_id) WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.employee_scoped_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = NEW.employee_id AND e.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Employee must belong to the same company' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.employee_scoped_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS employee_time_off_guard ON public.employee_time_off;
CREATE TRIGGER employee_time_off_guard BEFORE INSERT OR UPDATE ON public.employee_time_off
  FOR EACH ROW EXECUTE FUNCTION public.employee_scoped_guard();

-- Offline activity: new rows are always pending and owned by the caller; decisions only through
-- decide_offline_activity(); no overlap with another pending/approved entry of the same employee.
CREATE OR REPLACE FUNCTION public.offline_activities_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF current_setting('monisys.offline_decision', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'Offline activity cannot be edited; delete it while pending and record it again' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = NEW.employee_id AND e.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Employee must belong to the same company' USING ERRCODE = '22023';
  END IF;
  NEW.status := 'pending';
  NEW.decided_by := NULL; NEW.decided_at := NULL; NEW.decision_note := NULL;
  NEW.created_by := COALESCE(auth.uid(), NEW.created_by);
  NEW.note := btrim(NEW.note);
  IF NEW.start_at > now() THEN
    RAISE EXCEPTION 'Offline activity cannot start in the future' USING ERRCODE = '22023';
  END IF;
  IF NEW.start_at < now() - interval '62 days' THEN
    RAISE EXCEPTION 'Offline activity older than 62 days cannot be recorded' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('offline:' || NEW.employee_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.offline_activities o
             WHERE o.employee_id = NEW.employee_id AND o.status <> 'rejected'
               AND tstzrange(o.start_at, o.end_at) && tstzrange(NEW.start_at, NEW.end_at)) THEN
    RAISE EXCEPTION 'This overlaps another offline activity of the employee' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.offline_activities_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS offline_activities_guard ON public.offline_activities;
CREATE TRIGGER offline_activities_guard BEFORE INSERT OR UPDATE ON public.offline_activities
  FOR EACH ROW EXECUTE FUNCTION public.offline_activities_guard();

-- ---------------------------------------------------------------------------
-- Who may manage an employee's attendance records: admins of the company, and managers whose
-- manager role covers the employee's department (company-wide managers: everyone).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_manage_employee(_employee_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (
    SELECT p.company_id FROM public.profiles p
    WHERE p.user_id = auth.uid() AND p.status = 'approved' AND p.company_id IS NOT NULL LIMIT 1
  ), emp AS (
    SELECT e.department_id FROM public.employees e, me WHERE e.id = _employee_id AND e.company_id = me.company_id
  ), roles AS (
    SELECT ur.role, ur.department_id FROM public.user_roles ur, me
    WHERE ur.user_id = auth.uid() AND (ur.company_id IS NULL OR ur.company_id = me.company_id)
  )
  SELECT EXISTS (SELECT 1 FROM emp) AND (
    EXISTS (SELECT 1 FROM roles WHERE role = 'admin')
    OR EXISTS (SELECT 1 FROM roles WHERE role = 'manager' AND department_id IS NULL)
    OR EXISTS (
      WITH RECURSIVE sub AS (
        SELECT r.department_id AS id FROM roles r WHERE r.role = 'manager' AND r.department_id IS NOT NULL
        UNION
        SELECT c.id FROM public.departments c JOIN sub ON c.parent_id = sub.id
      )
      SELECT 1 FROM sub, emp WHERE sub.id = emp.department_id))
$$;
REVOKE EXECUTE ON FUNCTION public.can_manage_employee(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_manage_employee(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.employee_in_scope(_employee_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.employees e
    WHERE e.id = _employee_id AND e.company_id = public.get_user_company_id(auth.uid())
      AND (public.activity_scope_departments() IS NULL OR e.department_id = ANY (public.activity_scope_departments())))
$$;
REVOKE EXECUTE ON FUNCTION public.employee_in_scope(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.employee_in_scope(uuid) TO authenticated;

-- Approve or reject offline activity: another admin/manager than the one who recorded it.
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
-- RLS and audit
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['work_schedules', 'work_schedule_assignments', 'work_calendar_days'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('DROP POLICY IF EXISTS "Company members read %1$s" ON public.%1$I', t);
    EXECUTE format('CREATE POLICY "Company members read %1$s" ON public.%1$I FOR SELECT TO authenticated
                    USING (company_id = public.get_user_company_id(auth.uid()))', t);
    EXECUTE format('DROP POLICY IF EXISTS "Admins manage %1$s" ON public.%1$I', t);
    EXECUTE format('CREATE POLICY "Admins manage %1$s" ON public.%1$I FOR ALL TO authenticated
                    USING (company_id = public.get_user_company_id(auth.uid())
                           AND public.has_any_role(ARRAY[''admin'']::public.app_role[]))
                    WITH CHECK (company_id = public.get_user_company_id(auth.uid())
                                AND public.has_any_role(ARRAY[''admin'']::public.app_role[]))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['employee_time_off', 'offline_activities'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('DROP POLICY IF EXISTS "Scoped members read %1$s" ON public.%1$I', t);
    EXECUTE format('CREATE POLICY "Scoped members read %1$s" ON public.%1$I FOR SELECT TO authenticated
                    USING (company_id = public.get_user_company_id(auth.uid()) AND public.employee_in_scope(employee_id))', t);
    EXECUTE format('DROP POLICY IF EXISTS "Managers add %1$s" ON public.%1$I', t);
    EXECUTE format('CREATE POLICY "Managers add %1$s" ON public.%1$I FOR INSERT TO authenticated
                    WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.can_manage_employee(employee_id))', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['work_schedules', 'work_schedule_assignments', 'work_calendar_days', 'employee_time_off', 'offline_activities'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS audit_row_change ON public.%I', t);
    EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS set_updated_at ON public.work_schedules;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.work_schedules FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP POLICY IF EXISTS "Managers change time off" ON public.employee_time_off;
CREATE POLICY "Managers change time off" ON public.employee_time_off FOR UPDATE TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.can_manage_employee(employee_id))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.can_manage_employee(employee_id));
DROP POLICY IF EXISTS "Managers delete time off" ON public.employee_time_off;
CREATE POLICY "Managers delete time off" ON public.employee_time_off FOR DELETE TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.can_manage_employee(employee_id));
-- Offline activity: no UPDATE policy (decisions go through the RPC); delete while pending by its
-- author, or by an admin.
DROP POLICY IF EXISTS "Authors or admins delete pending offline activity" ON public.offline_activities;
CREATE POLICY "Authors or admins delete pending offline activity" ON public.offline_activities FOR DELETE TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND status = 'pending'
         AND (created_by = auth.uid() OR public.has_any_role(ARRAY['admin']::public.app_role[])));

-- ---------------------------------------------------------------------------
-- One-time copy of legacy shifts (department assignment from 2000-01-01).
-- ---------------------------------------------------------------------------
WITH src AS (
  SELECT s.*, ARRAY(SELECT DISTINCT CASE lower(d) WHEN 'mon' THEN 1 WHEN 'tue' THEN 2 WHEN 'wed' THEN 3 WHEN 'thu' THEN 4
                                                  WHEN 'fri' THEN 5 WHEN 'sat' THEN 6 WHEN 'sun' THEN 7 END
                    FROM unnest(s.working_days) d
                    WHERE lower(d) IN ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'))::smallint[] AS days
  FROM public.shifts s
  WHERE s.start_time <> s.end_time
    AND date_trunc('minute', s.start_time) = s.start_time AND date_trunc('minute', s.end_time) = s.end_time
    AND public.schedule_shift_seconds(s.start_time, s.end_time) <= 16 * 3600
    AND public.schedule_shift_seconds(s.start_time, s.end_time) + public.seconds_after_day_start(s.start_time, 0::smallint) <= 86400
    AND NOT EXISTS (SELECT 1 FROM public.work_schedules w WHERE w.source_shift_id = s.id)
), ins AS (
  INSERT INTO public.work_schedules (company_id, name, workdays, start_time, end_time, source_shift_id, created_by)
  SELECT src.company_id, left(src.shift_name || ' (shift ' || left(src.id::text, 8) || ')', 80), src.days,
         src.start_time, src.end_time, src.id, NULL
  FROM src
  ON CONFLICT DO NOTHING
  RETURNING id, company_id, source_shift_id
)
INSERT INTO public.work_schedule_assignments (company_id, schedule_id, target_type, target_id, valid_from, created_by)
SELECT DISTINCT ON (s.department_id) ins.company_id, ins.id, 'department', s.department_id, '2000-01-01'::date, NULL::uuid
FROM ins JOIN public.shifts s ON s.id = ins.source_shift_id
WHERE NOT EXISTS (SELECT 1 FROM public.work_schedule_assignments a
                  WHERE a.target_type = 'department' AND a.target_id = s.department_id)
ORDER BY s.department_id, s.created_at;  -- one schedule per department; other shifts stay unassigned
