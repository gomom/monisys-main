-- Initial company + admin. Idempotent; never downgrades or overwrites operator changes:
-- the license is only upgraded while it is still the automatic trial.
\set ON_ERROR_STOP on
BEGIN;
\o /dev/null
SELECT set_config('seed.admin_email', :'admin_email', true),
       set_config('seed.company_name', :'company_name', true);
\o

DO $$
DECLARE
  _email text := current_setting('seed.admin_email');
  _company text := current_setting('seed.company_name');
  _uid uuid;
  _cid uuid;
BEGIN
  SELECT id INTO _uid FROM auth.users WHERE lower(email) = lower(_email) LIMIT 1;
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'admin user % not found in auth.users', _email;
  END IF;

  -- The default company, whatever it is called now: renaming it must not create a second one.
  SELECT id INTO _cid FROM public.companies ORDER BY is_default DESC, (name = _company) DESC, created_at LIMIT 1;
  IF _cid IS NULL THEN
    INSERT INTO public.companies (name) VALUES (_company) RETURNING id INTO _cid; -- trigger adds a trial
    RAISE WARNING 'bootstrap: created company %', _company;
  END IF;

  -- Vendor's own company: Enterprise, active, no expiry.
  INSERT INTO public.licenses (company_id, plan, status, max_seats, notes)
  VALUES (_cid, 'enterprise', 'active', 9999, 'Created by bootstrap')
  ON CONFLICT (company_id) DO NOTHING;
  UPDATE public.licenses
     SET plan = 'enterprise', status = 'active', max_seats = 9999,
         expires_at = NULL, trial_ends_at = NULL, notes = 'Created by bootstrap', updated_at = now()
   WHERE company_id = _cid AND status = 'trial';

  -- handle_new_user created a pending profile; approve it into the company.
  INSERT INTO public.profiles (user_id, email, username, company_id, status)
  VALUES (_uid, _email, split_part(_email, '@', 1), _cid, 'approved')
  ON CONFLICT (user_id) DO UPDATE SET company_id = EXCLUDED.company_id, status = 'approved';

  DELETE FROM public.user_roles WHERE user_id = _uid AND (role <> 'admin' OR company_id IS DISTINCT FROM _cid);
  INSERT INTO public.user_roles (user_id, role, company_id)
  SELECT _uid, 'admin', _cid
  WHERE NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _uid AND role = 'admin' AND company_id = _cid);

  INSERT INTO public.platform_admins (user_id) VALUES (_uid) ON CONFLICT DO NOTHING;

  -- The company's branding row is created with it; give it the name if it still has the default one.
  UPDATE public.branding SET company_name = _company, updated_at = now()
   WHERE company_id = _cid AND company_name = 'Monitoring System';
END;
$$;

-- Mark stale sessions idle every 5 minutes (in-database; no HTTP cron caller needed).
\o /dev/null
SELECT cron.schedule('cleanup-stale-sessions', '*/5 * * * *', 'SELECT public.cleanup_stale_sessions()');

\o
COMMIT;
