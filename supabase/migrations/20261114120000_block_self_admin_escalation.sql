-- Block self-service privilege escalation (2026-11-14). Idempotent; safe to re-run.
--
-- Closes two paths by which any signed-in account could make itself an admin:
--   1. profiles: "Users can update own profile" had no WITH CHECK, so a user could
--      set their own status to 'approved' and company_id to any tenant.
--   2. setup_company(): SECURITY DEFINER with no caller check, so any caller could
--      pass any _user_id, and even a pending user could make themselves admin.
-- Admins are still created by an existing admin (approve + assign role) or from
-- the SQL editor with scripts/grant-admin.sql.

-- ===========================================================================
-- 1. Users must not change their own tenant / approval columns.
-- ===========================================================================
-- SECURITY INVOKER on purpose: current_user is 'authenticated' for direct API
-- calls and the definer (postgres) inside SECURITY DEFINER RPCs.
CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW; -- service_role / definer functions / migrations / SQL editor
  END IF;

  IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'profiles.user_id is immutable' USING ERRCODE = '42501';
  END IF;

  IF NEW.company_id IS DISTINCT FROM OLD.company_id
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.department IS DISTINCT FROM OLD.department THEN
    IF OLD.user_id = auth.uid() THEN
      RAISE EXCEPTION 'You cannot change company, status, email or department on your own profile'
        USING ERRCODE = '42501';
    END IF;
    IF NOT public.has_role(auth.uid(), 'admin'::app_role) THEN
      RAISE EXCEPTION 'Admin role required' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_profile_privileged_columns ON public.profiles;
CREATE TRIGGER guard_profile_privileged_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_privileged_columns();

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- Admins may claim company-less (pending) users only into their OWN company.
DROP POLICY IF EXISTS "Admins can update pending profiles" ON public.profiles;
CREATE POLICY "Admins can update pending profiles" ON public.profiles
  FOR UPDATE TO authenticated
  USING (company_id IS NULL AND public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (
    public.has_role(auth.uid(), 'admin'::app_role)
    AND (company_id IS NULL OR company_id = public.get_user_company_id(auth.uid()))
  );

-- ===========================================================================
-- 2. setup_company: only for yourself, only once approved, only without a company.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.setup_company(_user_id uuid, _company_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _company_id uuid;
  _status text;
  _current_company uuid;
  _name text := btrim(coalesce(_company_name, ''));
BEGIN
  IF auth.uid() IS NULL OR _user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF char_length(_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Company name must be 1-120 characters' USING ERRCODE = '22023';
  END IF;

  -- Lock the profile row so concurrent calls cannot create two companies.
  SELECT status, company_id INTO _status, _current_company
  FROM profiles WHERE user_id = _user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002';
  END IF;
  IF _status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Your account must be approved before creating a company' USING ERRCODE = '42501';
  END IF;
  IF _current_company IS NOT NULL THEN
    RAISE EXCEPTION 'User already belongs to a company' USING ERRCODE = '23505';
  END IF;

  INSERT INTO companies (name) VALUES (_name) RETURNING id INTO _company_id;
  UPDATE profiles SET company_id = _company_id WHERE user_id = _user_id;

  DELETE FROM user_roles WHERE user_id = _user_id;
  INSERT INTO user_roles (user_id, role, company_id) VALUES (_user_id, 'admin', _company_id);

  RETURN _company_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.setup_company(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.setup_company(uuid, text) TO authenticated;
