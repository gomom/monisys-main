-- Storage monitoring: monitored local paths and SMB/NFS shares, their sensor health, the file events
-- collected for them, and connection-test requests. Forward-only, idempotent.
--
-- Trust model
--   * Configuration (storage_targets) is written by company admins only; every change is audited
--     (audit_row_change) and bumps `version` for optimistic concurrency.
--   * Health (storage_target_status), events (storage_events) and test results are written only by
--     the sensor/collector through the service role. The console cannot forge them.
--   * No secrets are stored: `credential_ref` names a secret held by the collector host's secret
--     store. Columns that could carry secret material are rejected by name in test configs.
--   * Storage events are monitoring data: readable by monitoring roles with company-wide scope only
--     (share activity is not department-attributed, so department-scoped managers/viewers are denied).
-- Mirrors src/lib/storage-monitoring/{capabilities,validation}.ts.

-- ---------------------------------------------------------------------------
-- Capability matrix (what each source can see per target type)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.storage_category_supported(_type text, _source text, _cat text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN _source = 'reconciliation' AND _type IN ('local', 'smb', 'nfs')
      THEN _cat IN ('create', 'modify', 'delete', 'rename', 'permission', 'reconcile')
    WHEN _source = 'endpoint_sensor' AND _type = 'local'
      THEN _cat IN ('create', 'modify', 'delete', 'rename', 'permission', 'copy')
    WHEN _source = 'endpoint_sensor' AND _type IN ('smb', 'nfs')
      THEN _cat IN ('create', 'modify', 'delete', 'rename', 'copy')
    WHEN _source = 'server_audit' AND _type IN ('smb', 'nfs')
      THEN _cat IN ('create', 'modify', 'delete', 'rename', 'read', 'permission', 'copy')
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION public.storage_text_array_valid(_a text[], _max_items int, _pattern text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT cardinality(_a) <= _max_items
     AND NOT EXISTS (SELECT 1 FROM unnest(_a) x WHERE x IS NULL OR x !~ _pattern)
$$;

-- ---------------------------------------------------------------------------
-- Targets (configuration)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.storage_targets (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                 uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name                       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description                text CHECK (description IS NULL OR length(description) <= 1000),
  target_type                text NOT NULL CHECK (target_type IN ('local', 'smb', 'nfs')),
  path                       text CHECK (path IS NULL OR (length(path) <= 1024 AND path !~ '[[:cntrl:]]'
                                         AND (path ~ '^/' OR path ~ '^[A-Za-z]:[\\/]')
                                         AND path !~ '(^|[\\/])\.\.([\\/]|$)')),
  server                     text CHECK (server IS NULL OR (length(server) <= 253 AND server ~ '^[A-Za-z0-9.:\[\]-]+$')),
  share_or_export            text CHECK (share_or_export IS NULL OR (length(share_or_export) <= 1024 AND share_or_export !~ '[[:cntrl:]]'
                                                                    AND share_or_export !~ '(^|/)\.\.(/|$)')),
  sub_path                   text CHECK (sub_path IS NULL OR (length(sub_path) <= 1024 AND sub_path !~ '[[:cntrl:]]'
                                                               AND sub_path !~ '(^|[\\/])\.\.([\\/]|$)')),
  event_source               text NOT NULL CHECK (event_source IN ('endpoint_sensor', 'server_audit', 'reconciliation')),
  sensor_device_id           text NOT NULL CHECK (length(sensor_device_id) BETWEEN 1 AND 256),
  audit_integration          text CHECK (audit_integration IS NULL OR audit_integration IN
                                         ('windows_smb_audit', 'samba_full_audit', 'linux_auditd_nfs', 'netapp_fpolicy', 'other_nas')),
  reconcile_interval_minutes integer CHECK (reconcile_interval_minutes IS NULL OR reconcile_interval_minutes BETWEEN 5 AND 1440),
  recursive                  boolean NOT NULL DEFAULT true,
  include_patterns           text[] NOT NULL DEFAULT '{}' CHECK (public.storage_text_array_valid(include_patterns, 100, '^[^[:cntrl:]]{1,256}$')),
  exclude_patterns           text[] NOT NULL DEFAULT '{}' CHECK (public.storage_text_array_valid(exclude_patterns, 100, '^[^[:cntrl:]]{1,256}$')),
  file_extensions            text[] NOT NULL DEFAULT '{}' CHECK (public.storage_text_array_valid(file_extensions, 100, '^[a-z0-9]{1,16}$')),
  max_inspect_bytes          bigint CHECK (max_inspect_bytes IS NULL OR max_inspect_bytes BETWEEN 1 AND 2147483648),
  event_categories           text[] NOT NULL CHECK (cardinality(event_categories) BETWEEN 1 AND 8
                                                    AND event_categories <@ ARRAY['create', 'modify', 'delete', 'rename', 'read', 'permission', 'copy', 'reconcile']),
  policy_id                  uuid REFERENCES public.dlp_policies(id) ON DELETE SET NULL,
  retention_days             integer CHECK (retention_days IS NULL OR retention_days BETWEEN 1 AND 3650),
  forward_to_siem            boolean NOT NULL DEFAULT false,
  credential_ref             text CHECK (credential_ref IS NULL OR credential_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$'),
  tags                       text[] NOT NULL DEFAULT '{}' CHECK (public.storage_text_array_valid(tags, 20, '^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$')),
  owner                      text CHECK (owner IS NULL OR length(owner) <= 120),
  business_unit              text CHECK (business_unit IS NULL OR length(business_unit) <= 120),
  environment                text CHECK (environment IS NULL OR environment IN ('production', 'staging', 'development', 'other')),
  enabled                    boolean NOT NULL DEFAULT true,
  version                    integer NOT NULL DEFAULT 1,
  created_by                 uuid DEFAULT auth.uid(),
  updated_by                 uuid DEFAULT auth.uid(),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name),
  -- Shape per target type.
  CONSTRAINT storage_targets_local_shape CHECK (
    target_type <> 'local' OR (path IS NOT NULL AND server IS NULL AND share_or_export IS NULL AND sub_path IS NULL
                               AND credential_ref IS NULL AND event_source <> 'server_audit')),
  CONSTRAINT storage_targets_remote_shape CHECK (
    target_type = 'local' OR (server IS NOT NULL AND share_or_export IS NOT NULL
                              AND (event_source = 'server_audit' OR path IS NOT NULL))),
  CONSTRAINT storage_targets_nfs_export CHECK (target_type <> 'nfs' OR share_or_export ~ '^/'),
  CONSTRAINT storage_targets_smb_share CHECK (target_type <> 'smb' OR share_or_export ~ '^[^\\/:*?"<>|]{1,80}$'),
  -- Source-specific settings only where they apply.
  CONSTRAINT storage_targets_audit_integration CHECK (
    (event_source = 'server_audit') = (audit_integration IS NOT NULL)
    AND (audit_integration IS NULL
         OR (target_type = 'smb' AND audit_integration IN ('windows_smb_audit', 'samba_full_audit', 'netapp_fpolicy', 'other_nas'))
         OR (target_type = 'nfs' AND audit_integration IN ('linux_auditd_nfs', 'netapp_fpolicy', 'other_nas')))),
  CONSTRAINT storage_targets_reconcile_interval CHECK ((event_source = 'reconciliation') = (reconcile_interval_minutes IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS storage_targets_company_idx ON public.storage_targets (company_id, enabled);

CREATE OR REPLACE FUNCTION public.storage_target_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  c text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.company_id <> OLD.company_id THEN
    RAISE EXCEPTION 'Target company cannot change' USING ERRCODE = '42501';
  END IF;
  FOREACH c IN ARRAY NEW.event_categories LOOP
    IF NOT public.storage_category_supported(NEW.target_type, NEW.event_source, c) THEN
      RAISE EXCEPTION 'Event category % is not available from source % on % targets', c, NEW.event_source, NEW.target_type
        USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF NEW.policy_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.dlp_policies p WHERE p.id = NEW.policy_id AND p.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Policy not found' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.devices d WHERE d.device_id = NEW.sensor_device_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Sensor device not found in this company' USING ERRCODE = '22023';
  END IF;
  NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
    NEW.created_by := COALESCE(auth.uid(), NEW.created_by);
  ELSE
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS storage_target_before_write ON public.storage_targets;
CREATE TRIGGER storage_target_before_write BEFORE INSERT OR UPDATE ON public.storage_targets
  FOR EACH ROW EXECUTE FUNCTION public.storage_target_before_write();
DROP TRIGGER IF EXISTS set_updated_at ON public.storage_targets;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.storage_targets
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS audit_row_change ON public.storage_targets;
CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.storage_targets
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();

-- ---------------------------------------------------------------------------
-- Status (written by sensors/collectors only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.storage_target_status (
  target_id         uuid PRIMARY KEY REFERENCES public.storage_targets(id) ON DELETE CASCADE,
  company_id        uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  health            text NOT NULL DEFAULT 'unknown' CHECK (health IN ('healthy', 'degraded', 'error', 'unknown')),
  last_heartbeat_at timestamptz,
  last_event_at     timestamptz,
  last_reconcile_at timestamptz,
  sensor_version    text CHECK (sensor_version IS NULL OR length(sensor_version) <= 64),
  errors            jsonb NOT NULL DEFAULT '[]'::jsonb
                    CHECK (jsonb_typeof(errors) = 'array' AND jsonb_array_length(errors) <= 20 AND pg_column_size(errors) <= 8192),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Events (metadata only; never file contents)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.storage_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  target_id       uuid REFERENCES public.storage_targets(id) ON DELETE SET NULL,
  target_name     text NOT NULL CHECK (length(target_name) <= 120),   -- snapshot; survives target removal
  trace_id        text CHECK (trace_id IS NULL OR length(trace_id) <= 128),
  occurred_at     timestamptz NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  event_source    text NOT NULL CHECK (event_source IN ('endpoint_sensor', 'server_audit', 'reconciliation')),
  operation       text NOT NULL CHECK (operation IN ('create', 'modify', 'delete', 'rename', 'move', 'read', 'permission', 'ownership', 'copy', 'reconcile')),
  operation_basis text NOT NULL CHECK (operation_basis IN ('observed', 'inferred')),
  object_path     text NOT NULL CHECK (length(object_path) BETWEEN 1 AND 4096),
  object_kind     text NOT NULL DEFAULT 'unknown' CHECK (object_kind IN ('file', 'directory', 'unknown')),
  dest_path       text CHECK (dest_path IS NULL OR length(dest_path) <= 4096),
  actor           text CHECK (actor IS NULL OR length(actor) <= 256),
  actor_kind      text NOT NULL DEFAULT 'unknown' CHECK (actor_kind IN ('user', 'service', 'unknown')),
  attribution     text NOT NULL CHECK (attribution IN ('verified', 'reported', 'unknown')),
  result          text NOT NULL DEFAULT 'unknown' CHECK (result IN ('success', 'failure', 'unknown')),
  policy_id       uuid,
  policy_name     text CHECK (policy_name IS NULL OR length(policy_name) <= 120),
  policy_match    boolean NOT NULL DEFAULT false,
  severity        text CHECK (severity IS NULL OR severity IN ('low', 'medium', 'high', 'critical')),
  device_id       text CHECK (device_id IS NULL OR length(device_id) <= 256),
  correlation_id  text CHECK (correlation_id IS NULL OR length(correlation_id) <= 128),
  details         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 8192),
  -- Honesty rules: copies are always inferred; polling never attributes; only server audit verifies.
  CONSTRAINT storage_events_copy_inferred CHECK (operation <> 'copy' OR operation_basis = 'inferred'),
  CONSTRAINT storage_events_reconcile_unattributed CHECK (event_source <> 'reconciliation' OR attribution = 'unknown'),
  CONSTRAINT storage_events_verified_from_audit CHECK (attribution <> 'verified' OR event_source = 'server_audit'),
  CONSTRAINT storage_events_unknown_actor CHECK (attribution <> 'unknown' OR actor IS NULL OR actor_kind = 'unknown')
);
CREATE INDEX IF NOT EXISTS storage_events_company_time_idx ON public.storage_events (company_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS storage_events_target_time_idx ON public.storage_events (target_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS storage_events_policy_idx ON public.storage_events (company_id, occurred_at DESC) WHERE policy_match;

-- ---------------------------------------------------------------------------
-- Connection tests: the console requests, the sensor/collector answers.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.storage_target_tests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  target_id    uuid REFERENCES public.storage_targets(id) ON DELETE CASCADE,
  config       jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object' AND pg_column_size(config) <= 8192),
  requested_by uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'passed', 'failed', 'expired')),
  checks       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array' AND pg_column_size(checks) <= 8192),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS storage_target_tests_company_idx ON public.storage_target_tests (company_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS storage_target_tests_pending_idx ON public.storage_target_tests (status, requested_at) WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- Privileges and RLS
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.storage_targets, public.storage_target_status, public.storage_events, public.storage_target_tests
  FROM anon, authenticated;
GRANT SELECT, DELETE ON public.storage_targets TO authenticated;
GRANT INSERT (company_id, name, description, target_type, path, server, share_or_export, sub_path, event_source,
              sensor_device_id, audit_integration, reconcile_interval_minutes, recursive, include_patterns,
              exclude_patterns, file_extensions, max_inspect_bytes, event_categories, policy_id, retention_days,
              forward_to_siem, credential_ref, tags, owner, business_unit, environment, enabled)
  ON public.storage_targets TO authenticated;
GRANT UPDATE (name, description, target_type, path, server, share_or_export, sub_path, event_source,
              sensor_device_id, audit_integration, reconcile_interval_minutes, recursive, include_patterns,
              exclude_patterns, file_extensions, max_inspect_bytes, event_categories, policy_id, retention_days,
              forward_to_siem, credential_ref, tags, owner, business_unit, environment, enabled)
  ON public.storage_targets TO authenticated;
GRANT SELECT ON public.storage_target_status, public.storage_events, public.storage_target_tests TO authenticated;
GRANT ALL ON public.storage_targets, public.storage_target_status, public.storage_events, public.storage_target_tests TO service_role;

ALTER TABLE public.storage_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_target_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_target_tests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff read storage targets" ON public.storage_targets;
CREATE POLICY "Staff read storage targets" ON public.storage_targets FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND (public.can_view_monitoring() OR public.has_any_role(ARRAY['auditor']::public.app_role[])));
DROP POLICY IF EXISTS "Admins insert storage targets" ON public.storage_targets;
CREATE POLICY "Admins insert storage targets" ON public.storage_targets FOR INSERT TO authenticated
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));
DROP POLICY IF EXISTS "Admins update storage targets" ON public.storage_targets;
CREATE POLICY "Admins update storage targets" ON public.storage_targets FOR UPDATE TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));
DROP POLICY IF EXISTS "Admins delete storage targets" ON public.storage_targets;
CREATE POLICY "Admins delete storage targets" ON public.storage_targets FOR DELETE TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

DROP POLICY IF EXISTS "Staff read storage status" ON public.storage_target_status;
CREATE POLICY "Staff read storage status" ON public.storage_target_status FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND (public.can_view_monitoring() OR public.has_any_role(ARRAY['auditor']::public.app_role[])));

DROP POLICY IF EXISTS "Company-wide monitoring reads storage events" ON public.storage_events;
CREATE POLICY "Company-wide monitoring reads storage events" ON public.storage_events FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND public.can_view_monitoring()
         AND public.activity_scope_departments() IS NULL);

DROP POLICY IF EXISTS "Admins read storage tests" ON public.storage_target_tests;
CREATE POLICY "Admins read storage tests" ON public.storage_target_tests FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

-- ---------------------------------------------------------------------------
-- RPC: request a connection test (before or after saving). The config is the unsaved form, minus
-- anything secret; the assigned sensor/collector picks the request up on its next check-in.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.request_storage_target_test(_config jsonb, _target_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_id uuid;
  v_recent int;
  v_device text;
BEGIN
  IF auth.uid() IS NULL OR v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF _config IS NULL OR jsonb_typeof(_config) <> 'object' OR pg_column_size(_config) > 8192 THEN
    RAISE EXCEPTION 'Invalid test configuration' USING ERRCODE = '22023';
  END IF;
  -- Defense in depth: refuse anything that looks like secret material.
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(_config) k
             WHERE k ~* '(pass(word)?|secret|token|private_?key|api_?key)' AND k <> 'credential_ref') THEN
    RAISE EXCEPTION 'Secrets must not be sent; use a credential reference' USING ERRCODE = '22023';
  END IF;
  IF _target_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.storage_targets t WHERE t.id = _target_id AND t.company_id = v_company) THEN
    RAISE EXCEPTION 'Target not found' USING ERRCODE = '22023';
  END IF;
  v_device := _config ->> 'sensor_device_id';
  IF v_device IS NULL OR NOT EXISTS (SELECT 1 FROM public.devices d WHERE d.device_id = v_device AND d.company_id = v_company) THEN
    RAISE EXCEPTION 'Choose a sensor from this company' USING ERRCODE = '22023';
  END IF;
  -- Throttle duplicate submissions: at most 5 tests per admin per minute.
  SELECT count(*) INTO v_recent FROM public.storage_target_tests
   WHERE requested_by = auth.uid() AND requested_at > now() - interval '1 minute';
  IF v_recent >= 5 THEN
    RAISE EXCEPTION 'Too many tests; wait a minute' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.storage_target_tests (company_id, target_id, config, requested_by)
  VALUES (v_company, _target_id, _config, auth.uid())
  RETURNING id INTO v_id;
  PERFORM public._audit_insert(v_company, auth.uid(), 'user', 'storage_target.test', 'storage_target',
                               COALESCE(_target_id::text, v_id::text), 'success', NULL,
                               jsonb_build_object('test_id', v_id, 'sensor_device_id', v_device));
  RETURN v_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.request_storage_target_test(jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_storage_target_test(jsonb, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- RPC: page overview (RLS applies: SECURITY INVOKER)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.storage_monitoring_overview(_from timestamptz, _to timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'events_in_period', (SELECT count(*) FROM public.storage_events e WHERE e.occurred_at >= _from AND e.occurred_at < _to),
    'policy_matches_in_period', (SELECT count(*) FROM public.storage_events e WHERE e.policy_match AND e.occurred_at >= _from AND e.occurred_at < _to),
    'last_event_at', (SELECT max(s.last_event_at) FROM public.storage_target_status s)
  )
$$;
REVOKE EXECUTE ON FUNCTION public.storage_monitoring_overview(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.storage_monitoring_overview(timestamptz, timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.storage_target_recent_counts()
RETURNS TABLE (target_id uuid, event_count bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT e.target_id, count(*) FROM public.storage_events e
  WHERE e.target_id IS NOT NULL AND e.occurred_at >= now() - interval '24 hours'
  GROUP BY e.target_id
$$;
REVOKE EXECUTE ON FUNCTION public.storage_target_recent_counts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.storage_target_recent_counts() TO authenticated;

-- ---------------------------------------------------------------------------
-- Retention: per-target retention_days, default 180 days. Service role only (retention-run / cron).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purge_storage_events(_default_days int DEFAULT 180, _batch int DEFAULT 50000)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_deleted bigint;
BEGIN
  IF _default_days IS NULL OR _default_days < 1 OR _default_days > 3650 OR _batch IS NULL OR _batch < 1 OR _batch > 1000000 THEN
    RAISE EXCEPTION 'Invalid retention arguments' USING ERRCODE = '22023';
  END IF;
  WITH doomed AS (
    SELECT e.id FROM public.storage_events e
    LEFT JOIN public.storage_targets t ON t.id = e.target_id
    WHERE e.occurred_at < now() - make_interval(days => COALESCE(t.retention_days, _default_days))
    LIMIT _batch
  )
  DELETE FROM public.storage_events e USING doomed WHERE e.id = doomed.id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.purge_storage_events(int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_storage_events(int, int) TO service_role;
