-- K1 (Kickidler gap analysis G1, G22): company time zone, department tree, monitored employees
-- bound to agent identities, and the read scope used by the analytics RPCs.
-- Forward-only and idempotent.

-- ---------------------------------------------------------------------------
-- Time zone validation (IANA names known to this server).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_valid_timezone(_tz text)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT _tz IS NOT NULL AND length(_tz) BETWEEN 1 AND 64
     AND EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = _tz)
$$;

-- ---------------------------------------------------------------------------
-- Company preferences used by reports: time zone and first day of the week (0 = Sunday ... 6).
-- ---------------------------------------------------------------------------
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'UTC';
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS week_start smallint NOT NULL DEFAULT 1;
ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_week_start_check;
ALTER TABLE public.companies ADD CONSTRAINT companies_week_start_check CHECK (week_start BETWEEN 0 AND 6);

CREATE OR REPLACE FUNCTION public.companies_validate_timezone()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.timezone IS DISTINCT FROM OLD.timezone THEN
    IF NOT public.is_valid_timezone(NEW.timezone) THEN
      RAISE EXCEPTION 'Unknown time zone' USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS companies_validate_timezone ON public.companies;
CREATE TRIGGER companies_validate_timezone BEFORE INSERT OR UPDATE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.companies_validate_timezone();

-- ---------------------------------------------------------------------------
-- Department tree: parent in the same company, no cycles, at most 8 levels.
-- ---------------------------------------------------------------------------
ALTER TABLE public.departments ADD COLUMN IF NOT EXISTS parent_id uuid
  REFERENCES public.departments(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS departments_parent_idx ON public.departments (parent_id) WHERE parent_id IS NOT NULL;
ALTER TABLE public.departments DROP CONSTRAINT IF EXISTS departments_name_length;
ALTER TABLE public.departments ADD CONSTRAINT departments_name_length
  CHECK (length(btrim(name)) BETWEEN 1 AND 128) NOT VALID;

CREATE OR REPLACE FUNCTION public.departments_tree_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ancestors int;
  v_cycle boolean;
  v_height int;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'A department cannot move to another company' USING ERRCODE = '22023';
  END IF;
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id THEN
    RETURN NEW;
  END IF;
  IF NEW.parent_id = NEW.id THEN
    RAISE EXCEPTION 'A department cannot be its own parent' USING ERRCODE = '22023';
  END IF;
  -- Serialise tree changes per company so two concurrent moves cannot form a cycle.
  PERFORM pg_advisory_xact_lock(hashtextextended('departments_tree:' || NEW.company_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = NEW.parent_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Parent department must belong to the same company' USING ERRCODE = '22023';
  END IF;
  WITH RECURSIVE up AS (
    SELECT d.id, d.parent_id, 1 AS depth FROM public.departments d WHERE d.id = NEW.parent_id
    UNION ALL
    SELECT d.id, d.parent_id, up.depth + 1 FROM public.departments d JOIN up ON d.id = up.parent_id
    WHERE up.depth < 32
  )
  SELECT max(depth), COALESCE(bool_or(id = NEW.id), false) INTO v_ancestors, v_cycle FROM up;
  IF v_cycle THEN
    RAISE EXCEPTION 'This move would create a cycle in the department tree' USING ERRCODE = '22023';
  END IF;
  v_height := 1;
  IF TG_OP = 'UPDATE' THEN
    WITH RECURSIVE down AS (
      SELECT d.id, 1 AS h FROM public.departments d WHERE d.id = NEW.id
      UNION ALL
      SELECT c.id, down.h + 1 FROM public.departments c JOIN down ON c.parent_id = down.id WHERE down.h < 32
    )
    SELECT max(h) INTO v_height FROM down;
  END IF;
  IF COALESCE(v_ancestors, 0) + COALESCE(v_height, 1) > 8 THEN
    RAISE EXCEPTION 'Department tree can be at most 8 levels deep' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.departments_tree_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS departments_tree_guard ON public.departments;
CREATE TRIGGER departments_tree_guard BEFORE INSERT OR UPDATE ON public.departments
  FOR EACH ROW EXECUTE FUNCTION public.departments_tree_guard();

-- ---------------------------------------------------------------------------
-- Read scope for activity analytics.
--   NULL      = the whole company (admin, analyst, or a company-wide manager/viewer role)
--   uuid[]    = these departments (department-scoped manager/viewer roles, with sub-departments)
--   '{}'      = nothing (no approved profile, auditor only, or no role)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activity_scope_departments()
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (
    SELECT p.company_id FROM public.profiles p
    WHERE p.user_id = auth.uid() AND p.status = 'approved' AND p.company_id IS NOT NULL
    LIMIT 1
  ), roles AS (
    SELECT ur.role, ur.department_id FROM public.user_roles ur, me
    WHERE ur.user_id = auth.uid() AND (ur.company_id IS NULL OR ur.company_id = me.company_id)
  )
  SELECT CASE
    WHEN auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM me) THEN '{}'::uuid[]
    WHEN EXISTS (SELECT 1 FROM roles WHERE role IN ('admin', 'analyst')) THEN NULL
    WHEN EXISTS (SELECT 1 FROM roles WHERE role IN ('manager', 'viewer') AND department_id IS NULL) THEN NULL
    ELSE COALESCE((
      WITH RECURSIVE sub AS (
        SELECT d.id FROM public.departments d, me
        WHERE d.company_id = me.company_id
          AND d.id IN (SELECT r.department_id FROM roles r WHERE r.role IN ('manager', 'viewer') AND r.department_id IS NOT NULL)
        UNION
        SELECT c.id FROM public.departments c JOIN sub ON c.parent_id = sub.id
      )
      SELECT array_agg(sub.id) FROM sub), '{}'::uuid[])
  END
$$;
REVOKE EXECUTE ON FUNCTION public.activity_scope_departments() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activity_scope_departments() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Employees: monitored people (not necessarily console users).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employees (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  full_name     text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 128),
  email         text CHECK (email IS NULL OR (length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  title         text CHECK (title IS NULL OR length(title) <= 128),
  department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL,
  timezone      text,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  user_id       uuid,
  created_by    uuid DEFAULT auth.uid(),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS employees_company_dept_idx ON public.employees (company_id, department_id);
CREATE UNIQUE INDEX IF NOT EXISTS employees_company_email_key
  ON public.employees (company_id, lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS employees_company_user_key
  ON public.employees (company_id, user_id) WHERE user_id IS NOT NULL;

-- Agent identities that belong to an employee. Usernames win over devices when both match.
CREATE TABLE IF NOT EXISTS public.employee_identities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('username', 'device')),
  value       text NOT NULL CHECK (length(value) BETWEEN 1 AND 256 AND value = lower(btrim(value))),
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, kind, value)
);
CREATE INDEX IF NOT EXISTS employee_identities_employee_idx ON public.employee_identities (employee_id);

CREATE OR REPLACE FUNCTION public.employees_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'An employee cannot move to another company' USING ERRCODE = '22023';
  END IF;
  NEW.full_name := btrim(NEW.full_name);
  NEW.email := NULLIF(lower(btrim(NEW.email)), '');
  NEW.title := NULLIF(btrim(NEW.title), '');
  IF NEW.department_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.departments d WHERE d.id = NEW.department_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Department must belong to the same company' USING ERRCODE = '22023';
  END IF;
  IF NEW.timezone IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.timezone IS DISTINCT FROM OLD.timezone)
     AND NOT public.is_valid_timezone(NEW.timezone) THEN
    RAISE EXCEPTION 'Unknown time zone' USING ERRCODE = '22023';
  END IF;
  IF NEW.user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.user_id IS DISTINCT FROM OLD.user_id) AND NOT EXISTS (
       SELECT 1 FROM public.profiles p WHERE p.user_id = NEW.user_id AND p.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Linked user must belong to the same company' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.employees_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS employees_guard ON public.employees;
CREATE TRIGGER employees_guard BEFORE INSERT OR UPDATE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.employees_guard();

CREATE OR REPLACE FUNCTION public.employee_identities_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.value := lower(btrim(NEW.value));
  IF NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = NEW.employee_id AND e.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Employee must belong to the same company' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.employee_identities_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS employee_identities_guard ON public.employee_identities;
CREATE TRIGGER employee_identities_guard BEFORE INSERT OR UPDATE ON public.employee_identities
  FOR EACH ROW EXECUTE FUNCTION public.employee_identities_guard();

ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.employees, public.employee_identities FROM anon;

DROP POLICY IF EXISTS "Scoped members read employees" ON public.employees;
CREATE POLICY "Scoped members read employees" ON public.employees FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND ((SELECT public.activity_scope_departments()) IS NULL
              OR department_id = ANY (COALESCE((SELECT public.activity_scope_departments()), '{}'::uuid[]))));
DROP POLICY IF EXISTS "Admins manage employees" ON public.employees;
CREATE POLICY "Admins manage employees" ON public.employees FOR ALL TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

DROP POLICY IF EXISTS "Admins and analysts read identities" ON public.employee_identities;
CREATE POLICY "Admins and analysts read identities" ON public.employee_identities FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND public.has_any_role(ARRAY['admin', 'analyst']::public.app_role[]));
DROP POLICY IF EXISTS "Admins manage identities" ON public.employee_identities;
CREATE POLICY "Admins manage identities" ON public.employee_identities FOR ALL TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

DROP TRIGGER IF EXISTS set_updated_at ON public.employees;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employees', 'employee_identities', 'departments'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS audit_row_change ON public.%I', t);
    EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
  END LOOP;
END $$;

-- Employee for an agent identity (username first, then device). NULL when unbound.
CREATE OR REPLACE FUNCTION public.resolve_employee(_company uuid, _device_id text, _username text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT i.employee_id FROM public.employee_identities i
      WHERE i.company_id = _company AND i.kind = 'username' AND i.value = lower(btrim(_username))),
    (SELECT i.employee_id FROM public.employee_identities i
      WHERE i.company_id = _company AND i.kind = 'device' AND i.value = lower(btrim(_device_id))))
$$;
REVOKE EXECUTE ON FUNCTION public.resolve_employee(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_employee(uuid, text, text) TO service_role;
