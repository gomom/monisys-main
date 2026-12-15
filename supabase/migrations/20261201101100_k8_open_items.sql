-- K8 (open items from K1-K7; tasks/k8-open-items.md). Forward-only, idempotent.

-- 1. Auditors read configuration and the audit log only (roadmap section 5.6): raw monitoring data
--    (events, alerts, sessions, devices, USB events, the app/site list, colleagues' profiles) is for
--    admin, manager, viewer and analyst. All policies from K7 call this function, so they follow.
CREATE OR REPLACE FUNCTION public.can_view_monitoring()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.has_any_role(ARRAY['admin', 'manager', 'viewer', 'analyst']::public.app_role[])
$$;
REVOKE EXECUTE ON FUNCTION public.can_view_monitoring() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_monitoring() TO authenticated, service_role;

-- Auditors still need colleagues' names and emails to read the audit log.
DROP POLICY IF EXISTS "Users can view company profiles" ON public.profiles;
CREATE POLICY "Users can view company profiles" ON public.profiles FOR SELECT TO authenticated
  USING (user_id = auth.uid()
         OR (company_id = public.get_user_company_id(auth.uid())
             AND (public.can_view_monitoring() OR public.has_any_role(ARRAY['auditor']::public.app_role[])))
         OR (company_id IS NULL AND public.has_role(auth.uid(), 'admin'::public.app_role)));

-- 2. Device status: the agent sets "online" on every upload; nothing set it back. The existing
--    cleanup job (every 5 minutes) now marks devices offline after 3 minutes without a check-in,
--    the same rule as Live Monitoring and System Status. Return value unchanged (sessions marked idle).
CREATE OR REPLACE FUNCTION public.cleanup_stale_sessions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  affected integer;
BEGIN
  -- Only mark stale active sessions as idle, never terminate them
  UPDATE sessions
  SET status = 'idle'
  WHERE status = 'active'
    AND last_activity < now() - interval '90 seconds';
  GET DIAGNOSTICS affected = ROW_COUNT;

  UPDATE devices
  SET status = 'offline'
  WHERE status = 'online'
    AND (last_seen IS NULL OR last_seen < now() - interval '3 minutes');

  RETURN affected;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.cleanup_stale_sessions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_stale_sessions() TO service_role;
