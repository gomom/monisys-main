-- Multi-company profiles. See tasks/multi-company.md.
-- One installation hosts several companies, each with its own users, devices, data, branding and
-- subscription. Most tables were already scoped by company; this closes what was not:
--   1. a default company, and every legacy row without a company assigned to it;
--   2. device ids unique per company instead of across the installation;
--   3. only the platform operator creates companies;
--   4. people who signed up without an invitation are handled by the default company only;
--   5. branding and logo files per company;
--   6. screenshot files: a device id can no longer pass for another company's folder;
--   7. the audit log: the platform operator no longer reads other companies' entries.
-- Forward-only, safe to re-run. Deploy together with the agent-ingest and policy-bundle functions.

-- 1. Default company ------------------------------------------------------------------------------
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS companies_one_default ON public.companies (is_default) WHERE is_default;
COMMENT ON COLUMN public.companies.is_default IS 'The installation''s original company; receives data and sign-ups that belong to no other company';

-- The first company of an installation is the default.
CREATE OR REPLACE FUNCTION public.companies_first_is_default()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM companies WHERE is_default) THEN
    NEW.is_default := true;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.companies_first_is_default() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS companies_first_is_default ON public.companies;
CREATE TRIGGER companies_first_is_default BEFORE INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.companies_first_is_default();

DO $$
DECLARE
  _def uuid;
  _orphans boolean;
  t text;
BEGIN
  SELECT id INTO _def FROM public.companies WHERE is_default;
  IF _def IS NULL THEN
    SELECT id INTO _def FROM public.companies ORDER BY created_at, id LIMIT 1;
    IF _def IS NOT NULL THEN
      UPDATE public.companies SET is_default = true WHERE id = _def;
    END IF;
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.devices WHERE company_id IS NULL)
      OR EXISTS (SELECT 1 FROM public.events WHERE company_id IS NULL)
      OR EXISTS (SELECT 1 FROM public.sessions WHERE company_id IS NULL)
      OR EXISTS (SELECT 1 FROM public.screenshots WHERE company_id IS NULL)
      OR EXISTS (SELECT 1 FROM public.alerts WHERE company_id IS NULL)
      OR EXISTS (SELECT 1 FROM public.usb_events WHERE company_id IS NULL)
      OR EXISTS (SELECT 1 FROM public.profiles WHERE company_id IS NULL AND status = 'approved')
    INTO _orphans;

  IF _orphans THEN
    IF _def IS NULL THEN
      INSERT INTO public.companies (name) VALUES ('Default company') RETURNING id INTO _def;
      UPDATE public.companies SET is_default = true WHERE id = _def;
    END IF;

    -- Existing devices and people are never refused: they were already here.
    ALTER TABLE public.devices DISABLE TRIGGER enforce_device_limit;
    ALTER TABLE public.profiles DISABLE TRIGGER enforce_license_seats;

    -- Activity goes to the company of its device when that is known, otherwise to the default.
    FOREACH t IN ARRAY ARRAY['events', 'sessions', 'screenshots', 'alerts', 'usb_events'] LOOP
      EXECUTE format(
        'UPDATE public.%I x SET company_id = COALESCE('
        '(SELECT d.company_id FROM public.devices d WHERE d.device_id = x.device_id AND d.company_id IS NOT NULL ORDER BY d.created_at LIMIT 1), $1) '
        'WHERE x.company_id IS NULL', t) USING _def;
    END LOOP;
    UPDATE public.devices SET company_id = _def WHERE company_id IS NULL;

    UPDATE public.profiles SET company_id = _def WHERE company_id IS NULL AND status = 'approved';
    -- Their roles follow. An administrator role without a company is left inert: an admin grants it again.
    UPDATE public.user_roles r SET company_id = _def
      FROM public.profiles p
     WHERE p.user_id = r.user_id AND p.company_id = _def AND p.status = 'approved'
       AND r.company_id IS NULL AND r.role <> 'admin'
       AND NOT EXISTS (SELECT 1 FROM public.user_roles r2 WHERE r2.user_id = r.user_id AND r2.role = r.role AND r2.company_id = _def);

    ALTER TABLE public.devices ENABLE TRIGGER enforce_device_limit;
    ALTER TABLE public.profiles ENABLE TRIGGER enforce_license_seats;

    -- Not over its device limit because of this move.
    UPDATE public.licenses l SET max_devices = LEAST(d.n, 100000)
      FROM (SELECT count(*)::int AS n FROM public.devices WHERE company_id = _def) d, public.subscription_plans p
     WHERE l.company_id = _def AND p.plan = l.plan AND d.n > COALESCE(l.max_devices, p.max_devices);
  END IF;
END;
$$;

ALTER TABLE public.devices ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.events ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.sessions ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.screenshots ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.alerts ALTER COLUMN company_id SET NOT NULL;
ALTER TABLE public.usb_events ALTER COLUMN company_id SET NOT NULL;

-- Is the caller an admin of the default company?
CREATE OR REPLACE FUNCTION public.is_default_company_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.has_role(auth.uid(), 'admin'::app_role)
     AND EXISTS (SELECT 1 FROM companies c WHERE c.id = public.get_user_company_id(auth.uid()) AND c.is_default)
$$;
REVOKE EXECUTE ON FUNCTION public.is_default_company_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_default_company_admin() TO authenticated;

-- 2. Device ids are unique within a company. Before, the first company to use an id blocked it for
--    every other one.
ALTER TABLE public.devices DROP CONSTRAINT IF EXISTS devices_device_id_key;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_company_id_device_id_key') THEN
    ALTER TABLE public.devices ADD CONSTRAINT devices_company_id_device_id_key UNIQUE (company_id, device_id);
  END IF;
END;
$$;

-- 3. Companies ------------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Admins can create companies" ON public.companies;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.companies FROM anon, authenticated;
GRANT UPDATE (name, logo_url, timezone, week_start, attendance_day_start) ON public.companies TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_create_company(_name text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _clean text := btrim(coalesce(_name, ''));
  _id uuid;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'Only the platform operator can create companies' USING ERRCODE = '42501';
  END IF;
  IF char_length(_clean) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Company name must be 1-120 characters' USING ERRCODE = '22023';
  END IF;
  -- One creation at a time, so two clicks cannot create the same company twice.
  PERFORM pg_advisory_xact_lock(hashtextextended('platform_create_company', 0));
  IF EXISTS (SELECT 1 FROM companies WHERE lower(name) = lower(_clean)) THEN
    RAISE EXCEPTION 'A company named "%" already exists', _clean USING ERRCODE = '23505';
  END IF;
  INSERT INTO companies (name) VALUES (_clean) RETURNING id INTO _id; -- triggers add the trial, categories and branding
  PERFORM public._audit_insert(public.get_user_company_id(auth.uid()), auth.uid(), 'user', 'company.create', 'companies', _id::text,
                               'success', NULL, '{}'::jsonb);
  RETURN _id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.platform_create_company(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_create_company(text) TO authenticated;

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
  used_devices bigint,
  is_default boolean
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
         (SELECT count(*) FROM devices d WHERE d.company_id = c.id),
         c.is_default
  FROM companies c
  LEFT JOIN licenses l ON l.company_id = c.id
  LEFT JOIN subscription_plans sp ON sp.plan = l.plan
  ORDER BY c.is_default DESC, c.name;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.platform_license_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_license_overview() TO authenticated;

-- 4. People without a company (signed up, not invited): the default company's admins only. Before,
--    any company's admin could see, approve into their company, or delete them. -------------------
DROP POLICY IF EXISTS "Admins can delete pending profiles" ON public.profiles;
CREATE POLICY "Admins can delete pending profiles" ON public.profiles
  FOR DELETE TO authenticated USING (company_id IS NULL AND public.is_default_company_admin());
DROP POLICY IF EXISTS "Admins can update pending profiles" ON public.profiles;
CREATE POLICY "Admins can update pending profiles" ON public.profiles
  FOR UPDATE TO authenticated
  USING (company_id IS NULL AND public.is_default_company_admin())
  WITH CHECK (public.is_default_company_admin() AND (company_id IS NULL OR company_id = public.get_user_company_id(auth.uid())));
DROP POLICY IF EXISTS "Users can view company profiles" ON public.profiles;
CREATE POLICY "Users can view company profiles" ON public.profiles
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR (company_id = public.get_user_company_id(auth.uid())
        AND (public.can_view_monitoring() OR public.has_any_role(ARRAY['auditor']::public.app_role[])))
    OR (company_id IS NULL AND public.is_default_company_admin())
  );
DROP POLICY IF EXISTS "Admins can delete roles" ON public.user_roles;
CREATE POLICY "Admins can delete roles" ON public.user_roles
  FOR DELETE TO authenticated
  USING (
    (public.has_role(auth.uid(), 'admin'::app_role) AND company_id = public.get_user_company_id(auth.uid()))
    OR (company_id IS NULL AND public.is_default_company_admin())
  );

-- Two companies may invite the same address: the older invitation wins (before: whichever came first in the table).
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _invite RECORD;
BEGIN
  SELECT * INTO _invite FROM public.invitations
  WHERE email = NEW.email AND status = 'pending'
  ORDER BY created_at, id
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

-- 5. Branding per company. Before: one row for the whole installation that any company's admin
--    could edit. The existing row goes to the default company. -----------------------------------
ALTER TABLE public.branding ADD COLUMN IF NOT EXISTS company_id uuid REFERENCES public.companies(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS branding_one_per_company ON public.branding (company_id);
UPDATE public.branding SET company_id = (SELECT id FROM public.companies WHERE is_default)
 WHERE id = (SELECT id FROM public.branding WHERE company_id IS NULL ORDER BY updated_at DESC LIMIT 1)
   AND NOT EXISTS (SELECT 1 FROM public.branding b JOIN public.companies c ON c.id = b.company_id AND c.is_default);
INSERT INTO public.branding (company_id, company_name)
SELECT c.id, c.name FROM public.companies c
 WHERE NOT EXISTS (SELECT 1 FROM public.branding b WHERE b.company_id = c.id);

CREATE OR REPLACE FUNCTION public.companies_seed_branding()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.is_default THEN
    -- A fresh installation: the first company adopts the row the migrations created.
    UPDATE branding SET company_id = NEW.id,
           company_name = CASE WHEN company_name = 'Monitoring System' THEN NEW.name ELSE company_name END
     WHERE id = (SELECT id FROM branding WHERE company_id IS NULL ORDER BY updated_at DESC LIMIT 1);
    IF FOUND THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO branding (company_id, company_name) VALUES (NEW.id, NEW.name) ON CONFLICT (company_id) DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.companies_seed_branding() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS companies_seed_branding ON public.companies;
CREATE TRIGGER companies_seed_branding AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.companies_seed_branding();

DROP POLICY IF EXISTS "Anyone can read branding" ON public.branding;
DROP POLICY IF EXISTS "Admins can manage branding" ON public.branding;
DROP POLICY IF EXISTS "Users read own company branding" ON public.branding;
DROP POLICY IF EXISTS "Admins manage own company branding" ON public.branding;
CREATE POLICY "Users read own company branding" ON public.branding
  FOR SELECT TO authenticated USING (company_id = public.get_user_company_id(auth.uid()));
CREATE POLICY "Admins manage own company branding" ON public.branding
  FOR ALL TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_role(auth.uid(), 'admin'::app_role));

-- Logo files: your company's folder; the old shared "branding" folder only for the default company.
DROP POLICY IF EXISTS "Admins can write own company logos" ON storage.objects;
DROP POLICY IF EXISTS "Admins can update own company logos" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete own company logos" ON storage.objects;
CREATE POLICY "Admins can write own company logos" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'company-logos' AND public.has_role(auth.uid(), 'admin'::public.app_role)
    AND (split_part(name, '/', 1) = public.get_user_company_id(auth.uid())::text
         OR (split_part(name, '/', 1) = 'branding' AND public.is_default_company_admin())));
CREATE POLICY "Admins can update own company logos" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'company-logos' AND public.has_role(auth.uid(), 'admin'::public.app_role)
    AND (split_part(name, '/', 1) = public.get_user_company_id(auth.uid())::text
         OR (split_part(name, '/', 1) = 'branding' AND public.is_default_company_admin())))
  WITH CHECK (bucket_id = 'company-logos' AND public.has_role(auth.uid(), 'admin'::public.app_role)
    AND (split_part(name, '/', 1) = public.get_user_company_id(auth.uid())::text
         OR (split_part(name, '/', 1) = 'branding' AND public.is_default_company_admin())));
CREATE POLICY "Admins can delete own company logos" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'company-logos' AND public.has_role(auth.uid(), 'admin'::public.app_role)
    AND (split_part(name, '/', 1) = public.get_user_company_id(auth.uid())::text
         OR (split_part(name, '/', 1) = 'branding' AND public.is_default_company_admin())));

-- 6. Screenshot files. The legacy rule also accepted "<device id>/..." for any device of the caller's
--    company. Device ids are chosen by the agent, so a company could register a device named like
--    another company's id and pass for the owner of its folder. Legacy files must now be recorded
--    in the caller's own screenshots.
CREATE OR REPLACE FUNCTION public.screenshot_object_in_user_company(_name text, _user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH c AS (SELECT public.get_user_company_id(_user_id) AS company_id)
  SELECT _user_id IS NOT NULL
     AND (SELECT company_id FROM c) IS NOT NULL
     AND (
       split_part(_name, '/', 1) = (SELECT company_id FROM c)::text
       OR (
         NOT EXISTS (SELECT 1 FROM public.companies o WHERE o.id::text = split_part(_name, '/', 1))
         AND EXISTS (SELECT 1 FROM public.screenshots s
                     WHERE s.image_url = _name AND s.company_id = (SELECT company_id FROM c))
       )
     );
$$;

-- 7. Audit log: the platform operator read every company's entries (and saw them mixed into their own
--    settings history). Now: their own company's, plus entries that belong to no company. ------------
DROP POLICY IF EXISTS "Admins and auditors read own company audit" ON public.audit_events;
CREATE POLICY "Admins and auditors read own company audit" ON public.audit_events
  FOR SELECT TO authenticated
  USING (
    (company_id = public.get_user_company_id(auth.uid())
     AND public.has_any_role(ARRAY['admin', 'auditor']::public.app_role[]))
    OR (company_id IS NULL AND public.is_platform_admin())
  );

-- 8. The Settings overview counted unassigned sign-ups and read branding across companies. --------
CREATE OR REPLACE FUNCTION public.settings_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_result jsonb;
BEGIN
  IF v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;

  WITH recent AS (            -- activity subjects with activity in the last 7 days
    SELECT DISTINCT d.subject_id AS sid
    FROM public.activity_daily d
    WHERE d.company_id = v_company AND d.day >= current_date - 7
  ),
  bound AS (
    SELECT s.sid FROM public.scoped_subjects(v_company, NULL, NULL, NULL) s
  ),
  usage AS (
    SELECT COALESCE(sum(d.active_seconds), 0) AS active,
           COALESCE(sum(d.active_seconds) FILTER (WHERE i.category = 'uncategorized'), 0) AS uncategorized
    FROM public.activity_daily d
    JOIN public.activity_items i ON i.id = d.item_id
    WHERE d.company_id = v_company AND d.day >= current_date - 7
  )
  SELECT jsonb_build_object(
    'generated_at', now(),
    'organization', jsonb_build_object(
      'timezone', (SELECT c.timezone FROM public.companies c WHERE c.id = v_company),
      'departments', (SELECT count(*) FROM public.departments d WHERE d.company_id = v_company),
      'employees', (SELECT count(*) FROM public.employees e WHERE e.company_id = v_company AND e.status = 'active'),
      'employees_bound', (SELECT count(DISTINCT ei.employee_id) FROM public.employee_identities ei
                          JOIN public.employees e ON e.id = ei.employee_id AND e.status = 'active'
                          WHERE ei.company_id = v_company),
      'unassigned_identities_7d', (SELECT count(*) FROM recent r WHERE r.sid NOT IN (SELECT b.sid FROM bound b))),
    'labeling', (SELECT jsonb_build_object(
      'active_seconds_7d', u.active,
      'uncategorized_seconds_7d', u.uncategorized,
      'privacy_rules', (SELECT count(*) FROM public.privacy_rules p WHERE p.company_id = v_company AND p.enabled)) FROM usage u),
    'schedules', jsonb_build_object(
      'schedules', (SELECT count(*) FROM public.work_schedules w WHERE w.company_id = v_company),
      'assignments', (SELECT count(*) FROM public.work_schedule_assignments a WHERE a.company_id = v_company
                       AND (a.valid_to IS NULL OR a.valid_to >= current_date))),
    'events', jsonb_build_object(
      'rules_enabled', (SELECT count(*) FROM public.event_rules r WHERE r.company_id = v_company AND r.enabled),
      'rules_with_errors', (SELECT count(*) FROM public.event_rules r WHERE r.company_id = v_company AND r.enabled AND r.last_error IS NOT NULL),
      'channels_enabled', (SELECT count(*) FROM public.notification_channels c WHERE c.company_id = v_company AND c.enabled),
      'deliveries_failed_24h', (SELECT count(*) FROM public.notification_deliveries n WHERE n.company_id = v_company
                                 AND n.status = 'failed' AND n.created_at > now() - interval '24 hours')),
    'reports', jsonb_build_object(
      'schedules_enabled', (SELECT count(*) FROM public.report_schedules s WHERE s.company_id = v_company AND s.enabled),
      'failed_7d', (SELECT count(*) FROM public.report_runs r WHERE r.company_id = v_company AND r.status = 'failed'
                     AND r.created_at > now() - interval '7 days')),
    'users', jsonb_build_object(
      'approved', (SELECT count(*) FROM public.profiles p WHERE p.company_id = v_company AND p.status = 'approved'),
      'pending', (SELECT count(*) FROM public.profiles p WHERE p.status = 'pending' AND (p.company_id = v_company OR (p.company_id IS NULL AND public.is_default_company_admin()))),
      'invitations_pending', (SELECT count(*) FROM public.invitations i WHERE i.company_id = v_company AND i.status = 'pending')),
    'data', jsonb_build_object(
      'agents', (SELECT count(*) FROM public.devices d WHERE d.company_id = v_company),
      'agents_online', (SELECT count(*) FROM public.devices d WHERE d.company_id = v_company AND d.last_seen >= now() - interval '3 minutes'),
      'agents_silent_7d', (SELECT count(*) FROM public.devices d WHERE d.company_id = v_company
                            AND (d.last_seen IS NULL OR d.last_seen < now() - interval '7 days')),
      'screenshot_policies', (SELECT count(*) FROM public.screenshot_policies s WHERE s.company_id = v_company AND s.enabled),
      'screenshot_retention_days', public.retention_days_for(v_company, 'screenshots'),
      'events_retention_days', public.retention_days_for(v_company, 'events')),
    'security', jsonb_build_object(
      'license', (SELECT jsonb_build_object('plan', l.plan, 'status', l.status, 'expires_at', l.expires_at,
                    'trial_ends_at', l.trial_ends_at, 'valid', public.company_license_valid(v_company))
                  FROM public.licenses l WHERE l.company_id = v_company),
      'dlp_policies_enabled', (SELECT count(*) FROM public.dlp_policies p WHERE p.company_id = v_company AND p.enabled),
      'admins', (SELECT count(DISTINCT ur.user_id) FROM public.user_roles ur
                 JOIN public.profiles p ON p.user_id = ur.user_id AND p.status = 'approved' AND p.company_id = v_company
                 WHERE ur.role = 'admin' AND (ur.company_id IS NULL OR ur.company_id = v_company))),
    'address', jsonb_build_object(
      -- Where agents actually send their data (recorded by agent-ingest), newest first.
      'agents_by_host', COALESCE((SELECT jsonb_agg(jsonb_build_object('host', h.host, 'agents', h.agents, 'last_seen', h.last_seen) ORDER BY h.last_seen DESC NULLS LAST)
        FROM (SELECT d.server_host AS host, count(*) AS agents, max(d.last_seen) AS last_seen
              FROM public.devices d WHERE d.company_id = v_company GROUP BY d.server_host) h), '[]'::jsonb)),
    'branding', COALESCE((SELECT jsonb_build_object('name', b.company_name, 'has_logo', b.logo_url IS NOT NULL)
                          FROM public.branding b WHERE b.company_id = v_company), '{}'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$function$;

NOTIFY pgrst, 'reload schema';
