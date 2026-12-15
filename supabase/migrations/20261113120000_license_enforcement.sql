-- License enforcement.
--  * Licenses are issued by platform operators (platform_admins), not by company admins.
--  * Validity is enforced in RLS (restrictive policies on monitoring data), in agent-ingest
--    and admin-create-user, and seats are enforced by a trigger on profiles.
--  * Vendor-issued, single-use license keys are redeemed by company admins via activate_license().
--  * Every company gets a 14-day starter trial (new companies via trigger, existing via backfill).
-- Forward-only; safe to re-run.

-- ===========================================================================
-- 1. Platform operators. Seed with SQL only:
--      INSERT INTO public.platform_admins (user_id) VALUES ('<auth user uuid>');
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_admins FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.platform_admins FROM authenticated;

DROP POLICY IF EXISTS "Users can see own platform admin row" ON public.platform_admins;
CREATE POLICY "Users can see own platform admin row" ON public.platform_admins
  FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM platform_admins WHERE user_id = auth.uid())
$$;
REVOKE EXECUTE ON FUNCTION public.is_platform_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated, service_role;

-- ===========================================================================
-- 2. License validity (must match isLicenseValid in supabase/functions/_shared/license.ts)
-- ===========================================================================
ALTER TABLE public.licenses DROP CONSTRAINT IF EXISTS licenses_plan_check;
ALTER TABLE public.licenses ADD CONSTRAINT licenses_plan_check
  CHECK (plan IN ('starter', 'pro', 'enterprise')) NOT VALID;
ALTER TABLE public.licenses DROP CONSTRAINT IF EXISTS licenses_status_check;
ALTER TABLE public.licenses ADD CONSTRAINT licenses_status_check
  CHECK (status IN ('active', 'trial', 'expired', 'suspended')) NOT VALID;
ALTER TABLE public.licenses DROP CONSTRAINT IF EXISTS licenses_max_seats_check;
ALTER TABLE public.licenses ADD CONSTRAINT licenses_max_seats_check
  CHECK (max_seats BETWEEN 1 AND 100000) NOT VALID;

COMMENT ON COLUMN public.licenses.serial_key IS
  'Deprecated: company-generated keys had no meaning. Vendor keys live in license_keys.';

CREATE OR REPLACE FUNCTION public.license_is_valid(_status text, _expires_at timestamptz, _trial_ends_at timestamptz)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN _status = 'trial'  THEN _trial_ends_at IS NULL OR _trial_ends_at > now()
    WHEN _status = 'active' THEN _expires_at IS NULL OR _expires_at > now()
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION public.company_license_valid(_company_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT license_is_valid(status, expires_at, trial_ends_at) FROM licenses WHERE company_id = _company_id),
    false)
$$;
REVOKE EXECUTE ON FUNCTION public.company_license_valid(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.company_license_valid(uuid) TO service_role;

-- Caller-scoped wrapper used by RLS (does not reveal other companies' status).
CREATE OR REPLACE FUNCTION public.current_user_license_valid()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.company_license_valid(public.get_user_company_id(auth.uid()))
$$;
REVOKE EXECUTE ON FUNCTION public.current_user_license_valid() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_license_valid() TO authenticated, service_role;

-- ===========================================================================
-- 3. Licenses table: company admins read their own; only platform operators write.
--    No DELETE policy: suspend instead.
-- ===========================================================================
DROP POLICY IF EXISTS "Admins can manage licenses" ON public.licenses;
DROP POLICY IF EXISTS "Admins can read company license" ON public.licenses;
DROP POLICY IF EXISTS "Users can read own company license" ON public.licenses;
DROP POLICY IF EXISTS "Company admins read own license" ON public.licenses;
DROP POLICY IF EXISTS "Platform admins read licenses" ON public.licenses;
DROP POLICY IF EXISTS "Platform admins insert licenses" ON public.licenses;
DROP POLICY IF EXISTS "Platform admins update licenses" ON public.licenses;

CREATE POLICY "Company admins read own license" ON public.licenses
  FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_role(auth.uid(), 'admin'::app_role));
CREATE POLICY "Platform admins read licenses" ON public.licenses
  FOR SELECT TO authenticated USING (public.is_platform_admin());
CREATE POLICY "Platform admins insert licenses" ON public.licenses
  FOR INSERT TO authenticated WITH CHECK (public.is_platform_admin());
CREATE POLICY "Platform admins update licenses" ON public.licenses
  FOR UPDATE TO authenticated USING (public.is_platform_admin()) WITH CHECK (public.is_platform_admin());

REVOKE ALL ON public.licenses FROM anon;
REVOKE DELETE ON public.licenses FROM authenticated;

-- ===========================================================================
-- 4. Trials: every new company gets a 14-day starter trial; backfill existing ones.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.create_trial_license()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO licenses (company_id, plan, status, max_seats, trial_ends_at)
  VALUES (NEW.id, 'starter', 'trial', 5, now() + interval '14 days')
  ON CONFLICT (company_id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.create_trial_license() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS create_trial_license ON public.companies;
CREATE TRIGGER create_trial_license
  AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.create_trial_license();

-- Seats start at the current approved headcount so nobody is over the limit on day one.
INSERT INTO public.licenses (company_id, plan, status, max_seats, trial_ends_at)
SELECT c.id, 'starter', 'trial',
       GREATEST(5, (SELECT count(*) FROM public.profiles p WHERE p.company_id = c.id AND p.status = 'approved'))::int,
       now() + interval '14 days'
FROM public.companies c
WHERE NOT EXISTS (SELECT 1 FROM public.licenses l WHERE l.company_id = c.id);

-- ===========================================================================
-- 5. Seats: approved profiles per company <= licenses.max_seats.
--    Only checked when a profile newly takes a seat; lowering max_seats never evicts anyone.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.enforce_license_seats()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _max integer;
  _used bigint;
BEGIN
  IF NEW.status IS DISTINCT FROM 'approved' OR NEW.company_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'approved' AND OLD.company_id IS NOT DISTINCT FROM NEW.company_id THEN
    RETURN NEW; -- already holds a seat here
  END IF;

  -- Lock the license row so concurrent approvals are serialized and the count is fresh.
  SELECT max_seats INTO _max FROM licenses WHERE company_id = NEW.company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Company has no license' USING ERRCODE = '23514', HINT = 'license_missing';
  END IF;

  SELECT count(*) INTO _used
  FROM profiles
  WHERE company_id = NEW.company_id AND status = 'approved' AND user_id <> NEW.user_id;

  IF _used >= _max THEN
    RAISE EXCEPTION 'Seat limit reached (% of % seats in use)', _used, _max
      USING ERRCODE = '23514', HINT = 'seat_limit';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.enforce_license_seats() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_license_seats ON public.profiles;
CREATE TRIGGER enforce_license_seats
  BEFORE INSERT OR UPDATE OF status, company_id ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_license_seats();

CREATE OR REPLACE FUNCTION public.company_seat_available(_company_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT l.max_seats > (SELECT count(*) FROM profiles p WHERE p.company_id = _company_id AND p.status = 'approved')
     FROM licenses l WHERE l.company_id = _company_id),
    false)
$$;
REVOKE EXECUTE ON FUNCTION public.company_seat_available(uuid) FROM PUBLIC, anon, authenticated;

-- Invited signups: approved if a seat is free, otherwise pending in the inviting company
-- (instead of the whole auth signup failing on the seat trigger).
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _invite RECORD;
BEGIN
  SELECT * INTO _invite FROM public.invitations
  WHERE email = NEW.email AND status = 'pending'
  LIMIT 1;

  IF _invite IS NOT NULL THEN
    INSERT INTO public.profiles (user_id, email, username, company_id, status)
    VALUES (
      NEW.id, NEW.email, SPLIT_PART(NEW.email, '@', 1), _invite.company_id,
      CASE WHEN public.company_seat_available(_invite.company_id) THEN 'approved' ELSE 'pending' END
    );

    INSERT INTO public.user_roles (user_id, role, company_id)
    VALUES (NEW.id, _invite.role, _invite.company_id);

    UPDATE public.invitations
    SET status = 'accepted', accepted_at = now()
    WHERE id = _invite.id;
  ELSE
    INSERT INTO public.profiles (user_id, email, username, status)
    VALUES (NEW.id, NEW.email, SPLIT_PART(NEW.email, '@', 1), 'pending');

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'viewer');
  END IF;

  RETURN NEW;
END;
$$;

-- ===========================================================================
-- 6. Monitoring data requires a valid license (restrictive: ANDed with existing policies).
--    The subselect makes Postgres evaluate it once per query, not per row.
--    Realtime subscriptions honour RLS, so live feeds stop too.
-- ===========================================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['events', 'screenshots', 'sessions', 'devices', 'alerts', 'usb_events'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Require valid license" ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY "Require valid license" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
      'USING ((SELECT public.current_user_license_valid())) '
      'WITH CHECK ((SELECT public.current_user_license_valid()))', t);
  END LOOP;
END;
$$;

-- ===========================================================================
-- 7. License summary for the signed-in user (always exactly one row).
-- ===========================================================================
DROP FUNCTION IF EXISTS public.get_my_license();
CREATE FUNCTION public.get_my_license()
RETURNS TABLE (
  has_license boolean,
  plan text,
  status text,
  max_seats integer,
  used_seats bigint,
  expires_at timestamptz,
  trial_ends_at timestamptz,
  is_valid boolean,
  is_platform_admin boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH me AS (SELECT public.get_user_company_id(auth.uid()) AS company_id)
  SELECT
    l.id IS NOT NULL,
    l.plan,
    l.status,
    l.max_seats,
    (SELECT count(*) FROM profiles p WHERE p.company_id = me.company_id AND p.status = 'approved'),
    l.expires_at,
    l.trial_ends_at,
    COALESCE(public.license_is_valid(l.status, l.expires_at, l.trial_ends_at), false),
    public.is_platform_admin()
  FROM me
  LEFT JOIN licenses l ON l.company_id = me.company_id
$$;
REVOKE EXECUTE ON FUNCTION public.get_my_license() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_license() TO authenticated;

-- Operator overview: every company with its license and seat usage.
DROP FUNCTION IF EXISTS public.platform_license_overview();
CREATE FUNCTION public.platform_license_overview()
RETURNS TABLE (
  license_id uuid,
  company_id uuid,
  company_name text,
  plan text,
  status text,
  max_seats integer,
  used_seats bigint,
  expires_at timestamptz,
  trial_ends_at timestamptz,
  notes text,
  is_valid boolean,
  updated_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT l.id, c.id, c.name, l.plan, l.status, l.max_seats,
         (SELECT count(*) FROM profiles p WHERE p.company_id = c.id AND p.status = 'approved'),
         l.expires_at, l.trial_ends_at, l.notes,
         COALESCE(public.license_is_valid(l.status, l.expires_at, l.trial_ends_at), false),
         l.updated_at
  FROM companies c
  LEFT JOIN licenses l ON l.company_id = c.id
  ORDER BY c.name;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.platform_license_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_license_overview() TO authenticated;

-- ===========================================================================
-- 8. Vendor license keys (single use). Raw key is shown once to the operator; only
--    sha256(normalized key) is stored.
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.license_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  key_prefix text NOT NULL CHECK (key_prefix ~ '^[0-9A-Z]{5}$'),
  plan text NOT NULL CHECK (plan IN ('starter', 'pro', 'enterprise')),
  max_seats integer NOT NULL CHECK (max_seats BETWEEN 1 AND 100000),
  duration_days integer NOT NULL CHECK (duration_days BETWEEN 1 AND 3660),
  redeem_by timestamptz,
  notes text CHECK (notes IS NULL OR char_length(notes) <= 500),
  created_by uuid DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  redeemed_at timestamptz,
  redeemed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  redeemed_company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL,
  revoked_at timestamptz
);
ALTER TABLE public.license_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.license_keys FROM anon;
REVOKE UPDATE, DELETE ON public.license_keys FROM authenticated;
GRANT UPDATE (revoked_at, notes) ON public.license_keys TO authenticated;

DROP POLICY IF EXISTS "Platform admins read license keys" ON public.license_keys;
DROP POLICY IF EXISTS "Platform admins issue license keys" ON public.license_keys;
DROP POLICY IF EXISTS "Platform admins update license keys" ON public.license_keys;
CREATE POLICY "Platform admins read license keys" ON public.license_keys
  FOR SELECT TO authenticated USING (public.is_platform_admin());
CREATE POLICY "Platform admins issue license keys" ON public.license_keys
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_platform_admin()
    AND created_by = auth.uid()
    AND redeemed_at IS NULL AND redeemed_by IS NULL AND redeemed_company_id IS NULL
    AND revoked_at IS NULL
  );
CREATE POLICY "Platform admins update license keys" ON public.license_keys
  FOR UPDATE TO authenticated
  USING (public.is_platform_admin()) WITH CHECK (public.is_platform_admin());

-- Redeem a key for the caller's company. Caller must be an approved admin of that company.
-- Same plan + still active => extends from the current expiry; otherwise starts now.
DROP FUNCTION IF EXISTS public.activate_license(text);
CREATE FUNCTION public.activate_license(_key text)
RETURNS TABLE (plan text, status text, max_seats integer, expires_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  _uid uuid := auth.uid();
  _cid uuid;
  _norm text;
  _k license_keys%ROWTYPE;
  _lic licenses%ROWTYPE;
  _has_lic boolean;
  _base timestamptz;
  _new_exp timestamptz;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT p.company_id INTO _cid FROM profiles p WHERE p.user_id = _uid AND p.status = 'approved';
  IF _cid IS NULL OR NOT EXISTS (
    SELECT 1 FROM user_roles r WHERE r.user_id = _uid AND r.role = 'admin' AND r.company_id = _cid
  ) THEN
    RAISE EXCEPTION 'Only company admins can activate a license' USING ERRCODE = '42501';
  END IF;

  _norm := upper(regexp_replace(coalesce(_key, ''), '\s', '', 'g'));
  IF _norm !~ '^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$' THEN
    RAISE EXCEPTION 'Invalid license key format' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO _k FROM license_keys k
  WHERE k.key_hash = encode(sha256(convert_to(_norm, 'UTF8')), 'hex')
  FOR UPDATE;
  IF NOT FOUND
     OR _k.revoked_at IS NOT NULL
     OR _k.redeemed_at IS NOT NULL
     OR (_k.redeem_by IS NOT NULL AND _k.redeem_by < now()) THEN
    -- One message for all cases: do not reveal whether a key exists.
    RAISE EXCEPTION 'Invalid or already used license key' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO _lic FROM licenses l WHERE l.company_id = _cid FOR UPDATE;
  _has_lic := FOUND;
  IF _has_lic AND _lic.status = 'suspended' THEN
    RAISE EXCEPTION 'License is suspended; contact support' USING ERRCODE = '42501';
  END IF;

  _base := CASE
    WHEN _has_lic AND _lic.status = 'active' AND _lic.plan = _k.plan AND _lic.expires_at > now()
      THEN _lic.expires_at
    ELSE now()
  END;
  _new_exp := _base + make_interval(days => _k.duration_days);

  INSERT INTO licenses (company_id, plan, status, max_seats, expires_at, trial_ends_at)
  VALUES (_cid, _k.plan, 'active', _k.max_seats, _new_exp, NULL)
  ON CONFLICT (company_id) DO UPDATE
    SET plan = EXCLUDED.plan,
        status = 'active',
        max_seats = EXCLUDED.max_seats,
        expires_at = EXCLUDED.expires_at,
        trial_ends_at = NULL,
        updated_at = now();

  UPDATE license_keys
  SET redeemed_at = now(), redeemed_by = _uid, redeemed_company_id = _cid
  WHERE id = _k.id;

  RETURN QUERY SELECT _k.plan, 'active'::text, _k.max_seats, _new_exp;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.activate_license(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activate_license(text) TO authenticated;
