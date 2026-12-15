-- Subscriptions by number of devices. See tasks/device-subscriptions.md.
--   * subscription_plans: the device limit each plan gives (operator-editable).
--   * licenses.max_devices / license_keys.max_devices: optional per-company limit; NULL = the plan's.
--   * enforce_device_limit: trigger on devices. Every registered device uses one slot; deleting it
--     frees the slot. Lowering a limit never removes devices, it only blocks new ones (the same
--     rule as console seats).
-- Forward-only, safe to re-run.

-- 1. Plans -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_plans (
  plan text PRIMARY KEY CHECK (plan IN ('starter', 'pro', 'enterprise')),
  max_devices integer NOT NULL CHECK (max_devices BETWEEN 1 AND 100000),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.subscription_plans (plan, max_devices)
VALUES ('starter', 10), ('pro', 50), ('enterprise', 9999)
ON CONFLICT (plan) DO NOTHING;

ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscription_plans FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.subscription_plans FROM authenticated;
GRANT SELECT ON public.subscription_plans TO authenticated;
GRANT UPDATE (max_devices, updated_at) ON public.subscription_plans TO authenticated;

DROP POLICY IF EXISTS "Signed-in users read plans" ON public.subscription_plans;
DROP POLICY IF EXISTS "Platform admins change plans" ON public.subscription_plans;
CREATE POLICY "Signed-in users read plans" ON public.subscription_plans
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Platform admins change plans" ON public.subscription_plans
  FOR UPDATE TO authenticated USING (public.is_platform_admin()) WITH CHECK (public.is_platform_admin());

-- 2. Per-company limits --------------------------------------------------------------------------
ALTER TABLE public.licenses ADD COLUMN IF NOT EXISTS max_devices integer;
ALTER TABLE public.license_keys ADD COLUMN IF NOT EXISTS max_devices integer;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'licenses_max_devices_check') THEN
    ALTER TABLE public.licenses ADD CONSTRAINT licenses_max_devices_check
      CHECK (max_devices IS NULL OR max_devices BETWEEN 1 AND 100000);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'license_keys_max_devices_check') THEN
    ALTER TABLE public.license_keys ADD CONSTRAINT license_keys_max_devices_check
      CHECK (max_devices IS NULL OR max_devices BETWEEN 1 AND 100000);
  END IF;
END;
$$;
COMMENT ON COLUMN public.licenses.max_devices IS 'Device limit for this company; NULL = subscription_plans.max_devices of its plan';

-- Companies already above their plan's limit keep what they have (no new company starts over the limit).
UPDATE public.licenses l
   SET max_devices = LEAST(d.n, 100000)
  FROM (SELECT company_id, count(*)::int AS n FROM public.devices WHERE company_id IS NOT NULL GROUP BY company_id) d,
       public.subscription_plans p
 WHERE d.company_id = l.company_id AND p.plan = l.plan
   AND l.max_devices IS NULL AND d.n > p.max_devices;

-- 3. Enforcement ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_device_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _lic licenses%ROWTYPE;
  _max integer;
  _used bigint;
BEGIN
  IF NEW.company_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.company_id IS NOT DISTINCT FROM OLD.company_id THEN
      RETURN NEW; -- already holds a slot here
    END IF;
  -- agent-ingest upserts on every check-in, and BEFORE INSERT fires for those too: a device that is
  -- already registered keeps its slot (and takes no lock).
  ELSIF EXISTS (SELECT 1 FROM devices d WHERE d.company_id = NEW.company_id AND d.device_id = NEW.device_id) THEN
    RETURN NEW;
  END IF;

  -- Serialize registrations per company so the count is exact.
  SELECT * INTO _lic FROM licenses WHERE company_id = NEW.company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Company has no license' USING ERRCODE = '23514', HINT = 'license_inactive';
  END IF;
  IF NOT COALESCE(license_is_valid(_lic.status, _lic.expires_at, _lic.trial_ends_at), false) THEN
    RAISE EXCEPTION 'License inactive' USING ERRCODE = '23514', HINT = 'license_inactive';
  END IF;
  -- The same device may have registered while this call waited for the lock.
  IF TG_OP = 'INSERT'
     AND EXISTS (SELECT 1 FROM devices d WHERE d.company_id = NEW.company_id AND d.device_id = NEW.device_id) THEN
    RETURN NEW;
  END IF;

  _max := COALESCE(_lic.max_devices, (SELECT p.max_devices FROM subscription_plans p WHERE p.plan = _lic.plan), 0);
  SELECT count(*) INTO _used FROM devices d WHERE d.company_id = NEW.company_id;
  IF _used >= _max THEN
    RAISE EXCEPTION 'Device limit reached: this subscription allows % devices and % are registered. Remove a device or upgrade the plan.', _max, _used
      USING ERRCODE = '23514', HINT = 'device_limit';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.enforce_device_limit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_device_limit ON public.devices;
CREATE TRIGGER enforce_device_limit
  BEFORE INSERT OR UPDATE OF company_id ON public.devices
  FOR EACH ROW EXECUTE FUNCTION public.enforce_device_limit();

-- 4. What the console reads ------------------------------------------------------------------------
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
  is_platform_admin boolean,
  max_devices integer,
  used_devices bigint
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
    public.is_platform_admin(),
    COALESCE(l.max_devices, sp.max_devices),
    (SELECT count(*) FROM devices d WHERE d.company_id = me.company_id)
  FROM me
  LEFT JOIN licenses l ON l.company_id = me.company_id
  LEFT JOIN subscription_plans sp ON sp.plan = l.plan
$$;
REVOKE EXECUTE ON FUNCTION public.get_my_license() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_license() TO authenticated;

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
  updated_at timestamptz,
  max_devices integer,            -- effective limit
  device_limit_override integer,  -- NULL = the plan's limit
  used_devices bigint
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
         l.updated_at,
         COALESCE(l.max_devices, sp.max_devices), l.max_devices,
         (SELECT count(*) FROM devices d WHERE d.company_id = c.id)
  FROM companies c
  LEFT JOIN licenses l ON l.company_id = c.id
  LEFT JOIN subscription_plans sp ON sp.plan = l.plan
  ORDER BY c.name;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.platform_license_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_license_overview() TO authenticated;

-- 5. Redeeming a key also sets the device limit (the key's, or the plan's when the key has none) ----
CREATE OR REPLACE FUNCTION public.activate_license(_key text)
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

  INSERT INTO licenses (company_id, plan, status, max_seats, max_devices, expires_at, trial_ends_at)
  VALUES (_cid, _k.plan, 'active', _k.max_seats, _k.max_devices, _new_exp, NULL)
  ON CONFLICT (company_id) DO UPDATE
    SET plan = EXCLUDED.plan,
        status = 'active',
        max_seats = EXCLUDED.max_seats,
        max_devices = EXCLUDED.max_devices,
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

NOTIFY pgrst, 'reload schema';
