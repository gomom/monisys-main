-- Security hardening (2026-11-12). Idempotent; safe to re-run.

-- ===========================================================================
-- 1. Profiles: users must not change their own tenant/approval/scope columns.
--    "Users can update own profile" has no WITH CHECK, so before this any user
--    could set profiles.company_id to another tenant and read its data.
-- ===========================================================================
-- SECURITY INVOKER on purpose: current_user is 'authenticated' for direct API
-- calls and the definer (postgres) inside SECURITY DEFINER RPCs like setup_company.
CREATE OR REPLACE FUNCTION public.guard_profile_privileged_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW; -- service_role / definer functions / migrations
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
-- 2. setup_company: callers may only set up a company for themselves.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.setup_company(_user_id uuid, _company_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _company_id uuid;
  _name text := btrim(coalesce(_company_name, ''));
BEGIN
  IF auth.uid() IS NULL OR _user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF char_length(_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Company name must be 1-120 characters' USING ERRCODE = '22023';
  END IF;

  -- Lock the profile row so concurrent calls cannot create two companies.
  PERFORM 1 FROM profiles WHERE user_id = _user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM profiles WHERE user_id = _user_id AND company_id IS NOT NULL) THEN
    RAISE EXCEPTION 'User already belongs to a company';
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

-- ===========================================================================
-- 3. Screenshots storage: private bucket, tenant-scoped reads/deletes.
--    Old policies let anyone (incl. anon) read, upload and delete every object.
-- ===========================================================================
UPDATE storage.buckets SET public = false WHERE id = 'screenshots';

DROP POLICY IF EXISTS "Public read access for screenshots" ON storage.objects;
DROP POLICY IF EXISTS "Service role can delete screenshots" ON storage.objects;
DROP POLICY IF EXISTS "Service role can upload screenshots" ON storage.objects;
DROP POLICY IF EXISTS "Company members can view screenshot files" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete screenshot files" ON storage.objects;

-- Object layouts: new "<company_id>/<device>/<file>", legacy "<device_id>/<file>".
CREATE OR REPLACE FUNCTION public.screenshot_object_in_user_company(_name text, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH c AS (SELECT public.get_user_company_id(_user_id) AS company_id)
  SELECT _user_id IS NOT NULL
     AND (SELECT company_id FROM c) IS NOT NULL
     AND (
       split_part(_name, '/', 1) = (SELECT company_id FROM c)::text
       OR EXISTS (
         SELECT 1 FROM public.devices d
         WHERE d.device_id = split_part(_name, '/', 1)
           AND d.company_id = (SELECT company_id FROM c)
       )
     );
$$;
REVOKE EXECUTE ON FUNCTION public.screenshot_object_in_user_company(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.screenshot_object_in_user_company(text, uuid) TO authenticated;

DROP POLICY IF EXISTS "Company members can read own screenshot files" ON storage.objects;
CREATE POLICY "Company members can read own screenshot files" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'screenshots' AND public.screenshot_object_in_user_company(name, auth.uid()));

DROP POLICY IF EXISTS "Company admins can delete own screenshot files" ON storage.objects;
CREATE POLICY "Company admins can delete own screenshot files" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'screenshots'
    AND public.has_role(auth.uid(), 'admin'::app_role)
    AND public.screenshot_object_in_user_company(name, auth.uid())
  );
-- No INSERT/UPDATE policy: only the ingest function (service role) writes here.

-- ===========================================================================
-- 4. Company logos: admins may only write their own company's folder
--    (plus "branding/" for the global branding logo; branding is a global singleton
--    editable by any company admin — known, unresolved multi-tenant issue).
-- ===========================================================================
DROP POLICY IF EXISTS "Admins can upload company logos" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete company logos" ON storage.objects;
DROP POLICY IF EXISTS "Admins can write own company logos" ON storage.objects;
DROP POLICY IF EXISTS "Admins can update own company logos" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete own company logos" ON storage.objects;

CREATE POLICY "Admins can write own company logos" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'company-logos'
    AND public.has_role(auth.uid(), 'admin'::app_role)
    AND split_part(name, '/', 1) IN (public.get_user_company_id(auth.uid())::text, 'branding')
  );
CREATE POLICY "Admins can update own company logos" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'company-logos'
    AND public.has_role(auth.uid(), 'admin'::app_role)
    AND split_part(name, '/', 1) IN (public.get_user_company_id(auth.uid())::text, 'branding')
  )
  WITH CHECK (
    bucket_id = 'company-logos'
    AND split_part(name, '/', 1) IN (public.get_user_company_id(auth.uid())::text, 'branding')
  );
CREATE POLICY "Admins can delete own company logos" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'company-logos'
    AND public.has_role(auth.uid(), 'admin'::app_role)
    AND split_part(name, '/', 1) IN (public.get_user_company_id(auth.uid())::text, 'branding')
  );

-- ===========================================================================
-- 5. Per-company agent API keys (replaces the single global AGENT_API_KEY).
--    Only the SHA-256 of the key is stored; the raw key is shown once in the UI.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.agent_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  key_prefix text NOT NULL CHECK (char_length(key_prefix) BETWEEN 4 AND 16),
  key_hash text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS agent_keys_company_idx ON public.agent_keys (company_id);

ALTER TABLE public.agent_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view company agent keys" ON public.agent_keys;
CREATE POLICY "Admins can view company agent keys" ON public.agent_keys
  FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Admins can create company agent keys" ON public.agent_keys;
CREATE POLICY "Admins can create company agent keys" ON public.agent_keys
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.get_user_company_id(auth.uid())
    AND public.has_role(auth.uid(), 'admin'::app_role)
    AND revoked_at IS NULL
    AND last_used_at IS NULL
  );

DROP POLICY IF EXISTS "Admins can revoke company agent keys" ON public.agent_keys;
CREATE POLICY "Admins can revoke company agent keys" ON public.agent_keys
  FOR UPDATE TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()));

-- Clients may only change name/revoked_at; never the hash or tenant.
REVOKE UPDATE ON public.agent_keys FROM authenticated, anon;
GRANT UPDATE (name, revoked_at) ON public.agent_keys TO authenticated;
REVOKE ALL ON public.agent_keys FROM anon;

-- ===========================================================================
-- 6. Atomic session touch for ingest (replaces read-modify-write of idle time).
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.touch_agent_session(
  _session_id uuid,
  _status text,
  _ip_address text,
  _idle_seconds integer
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE sessions
  SET last_activity = now(),
      status = _status,
      logout_time = NULL,
      ip_address = _ip_address,
      idle_time_seconds = COALESCE(idle_time_seconds, 0) + GREATEST(COALESCE(_idle_seconds, 0), 0)
  WHERE id = _session_id;
$$;
REVOKE EXECUTE ON FUNCTION public.touch_agent_session(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touch_agent_session(uuid, text, text, integer) TO service_role;

-- ===========================================================================
-- 7. Stale-session cleanup is a system job, not a client RPC.
-- ===========================================================================
REVOKE EXECUTE ON FUNCTION public.cleanup_stale_sessions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_stale_sessions() TO service_role;
