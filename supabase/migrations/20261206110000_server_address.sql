-- Settings Phase 3 (tasks/settings-phase3.md): record the address each agent sends its data to, so
-- the Server address page can compare it with the configured address. Forward-only, idempotent.

-- Host (name or IP, optional port) of the agent's last upload; set by agent-ingest (service role).
ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS server_host text;
ALTER TABLE public.devices DROP CONSTRAINT IF EXISTS devices_server_host_check;
ALTER TABLE public.devices ADD CONSTRAINT devices_server_host_check
  CHECK (server_host IS NULL OR (length(server_host) <= 255 AND server_host ~ '^[A-Za-z0-9.:\[\]_-]+$'));

-- The Settings status call gains agents grouped by the host they use.
CREATE OR REPLACE FUNCTION public.settings_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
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
      'pending', (SELECT count(*) FROM public.profiles p WHERE p.status = 'pending' AND (p.company_id = v_company OR p.company_id IS NULL)),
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
                          FROM public.branding b ORDER BY b.updated_at DESC NULLS LAST LIMIT 1), '{}'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.settings_overview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settings_overview() TO authenticated;
