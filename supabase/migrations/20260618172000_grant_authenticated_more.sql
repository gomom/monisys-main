-- Grant read access to `authenticated` role for tables used by the frontend
-- Run idempotently: checks if table exists before granting

DO $$
BEGIN
  IF to_regclass('public.branding') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.branding TO authenticated';
  END IF;

  IF to_regclass('public.events') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.events TO authenticated';
  END IF;

  IF to_regclass('public.alerts') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.alerts TO authenticated';
  END IF;

  IF to_regclass('public.devices') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.devices TO authenticated';
  END IF;

  IF to_regclass('public.sessions') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.sessions TO authenticated';
  END IF;

  IF to_regclass('public.screenshots') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.screenshots TO authenticated';
  END IF;

  IF to_regclass('public.app_rules') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.app_rules TO authenticated';
  END IF;

  IF to_regclass('public.companies') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.companies TO authenticated';
  END IF;

  IF to_regclass('public.departments') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.departments TO authenticated';
  END IF;

  IF to_regclass('public.usb_events') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.usb_events TO authenticated';
  END IF;

  IF to_regclass('public.usb_blocked_devices') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.usb_blocked_devices TO authenticated';
  END IF;

  IF to_regclass('public.shifts') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.shifts TO authenticated';
  END IF;

  IF to_regclass('public.invitations') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.invitations TO authenticated';
  END IF;

  IF to_regclass('public.user_roles') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.user_roles TO authenticated';
  END IF;

  IF to_regclass('public.profiles') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.profiles TO authenticated';
  END IF;

END
$$;
