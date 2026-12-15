-- Roadmap Phase 2: screenshot policies, monitoring pauses, retention and evidence access control.
-- COMPATIBILITY: screenshots are now readable only by admin/manager/analyst, and image bytes only
-- through the `evidence-url` Edge Function (which checks role + purpose and writes an audit row).
-- Viewers lose screenshot access; browsers can no longer read the storage bucket directly.

-- ---------------------------------------------------------------------------
-- Screenshot policies (most specific scope wins: device > department > company).
-- Enforced server-side by agent-ingest; agents receive them through the policy bundle.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.screenshot_policies (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  scope_type       text NOT NULL CHECK (scope_type IN ('company', 'department', 'device')),
  scope_id         text CHECK (scope_id IS NULL OR length(scope_id) BETWEEN 1 AND 128),
  enabled          boolean NOT NULL DEFAULT true,
  interval_seconds integer NOT NULL DEFAULT 300 CHECK (interval_seconds BETWEEN 60 AND 86400),
  schedule_days    smallint[] NOT NULL DEFAULT '{1,2,3,4,5}'
                   CHECK (cardinality(schedule_days) BETWEEN 1 AND 7 AND schedule_days <@ '{1,2,3,4,5,6,7}'::smallint[]),
  schedule_start   time NOT NULL DEFAULT '08:00',
  schedule_end     time NOT NULL DEFAULT '18:00',
  timezone         text NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 64),
  blur_mode        text NOT NULL DEFAULT 'none' CHECK (blur_mode IN ('none', 'blur')),
  retention_days   integer NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 1 AND 365),
  created_by       uuid DEFAULT auth.uid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope_type = 'company') = (scope_id IS NULL)),
  CHECK (schedule_end > schedule_start)
);
CREATE UNIQUE INDEX IF NOT EXISTS screenshot_policies_scope_unique
  ON public.screenshot_policies (company_id, scope_type, COALESCE(scope_id, ''));

-- Reject unknown IANA zones at write time (a CHECK cannot query pg_timezone_names).
CREATE OR REPLACE FUNCTION public.screenshot_policy_validate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
    RAISE EXCEPTION 'Unknown time zone: %', NEW.timezone USING ERRCODE = '22023';
  END IF;
  IF NEW.scope_type = 'department' AND NOT EXISTS (
       SELECT 1 FROM public.departments d WHERE d.id::text = NEW.scope_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Department not found in this company' USING ERRCODE = '23503';
  END IF;
  IF NEW.scope_type = 'device' AND NOT EXISTS (
       SELECT 1 FROM public.devices d WHERE d.device_id = NEW.scope_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Device not found in this company' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS screenshot_policy_validate ON public.screenshot_policies;
CREATE TRIGGER screenshot_policy_validate BEFORE INSERT OR UPDATE ON public.screenshot_policies
  FOR EACH ROW EXECUTE FUNCTION public.screenshot_policy_validate();

-- ---------------------------------------------------------------------------
-- Monitoring pauses: a visible, approved exception window for one device.
-- During an approved pause agent-ingest drops screenshots and activity content
-- (app/web/search/file); security events (usb, installs, heartbeat, session) are kept.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.monitoring_pauses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  device_id    text NOT NULL CHECK (length(device_id) BETWEEN 1 AND 128),
  reason       text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'denied', 'cancelled')),
  requested_by uuid DEFAULT auth.uid(),
  decided_by   uuid,
  decided_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '7 days')
);
CREATE INDEX IF NOT EXISTS monitoring_pauses_active_idx
  ON public.monitoring_pauses (company_id, device_id, starts_at, ends_at) WHERE status = 'approved';

-- Decisions are recorded server-side; a requester cannot approve their own request.
CREATE OR REPLACE FUNCTION public.monitoring_pause_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'requested';
    NEW.requested_by := auth.uid();
    NEW.decided_by := NULL;
    NEW.decided_at := NULL;
    IF NOT EXISTS (SELECT 1 FROM public.devices d WHERE d.device_id = NEW.device_id AND d.company_id = NEW.company_id) THEN
      RAISE EXCEPTION 'Device not found in this company' USING ERRCODE = '23503';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.company_id <> OLD.company_id OR NEW.device_id <> OLD.device_id OR NEW.requested_by IS DISTINCT FROM OLD.requested_by THEN
    RAISE EXCEPTION 'Pause scope cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF NEW.status <> OLD.status THEN
    IF OLD.status <> 'requested' AND NOT (OLD.status = 'approved' AND NEW.status = 'cancelled') THEN
      RAISE EXCEPTION 'Invalid pause status change % -> %', OLD.status, NEW.status USING ERRCODE = '22023';
    END IF;
    IF NEW.status = 'approved' AND auth.uid() IS NOT DISTINCT FROM OLD.requested_by THEN
      RAISE EXCEPTION 'A pause must be approved by someone other than the requester' USING ERRCODE = '42501';
    END IF;
    NEW.decided_by := auth.uid();
    NEW.decided_at := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS monitoring_pause_guard ON public.monitoring_pauses;
CREATE TRIGGER monitoring_pause_guard BEFORE INSERT OR UPDATE ON public.monitoring_pauses
  FOR EACH ROW EXECUTE FUNCTION public.monitoring_pause_guard();

-- ---------------------------------------------------------------------------
-- Retention per data type. Absent rows use the defaults in retention_days_for().
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.retention_policies (
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  data_type      text NOT NULL CHECK (data_type IN ('events', 'screenshots', 'usb_events', 'alerts', 'sessions', 'audit_events')),
  retention_days integer NOT NULL CHECK (retention_days BETWEEN 1 AND 3650),
  updated_by     uuid DEFAULT auth.uid(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, data_type),
  CHECK (data_type <> 'audit_events' OR retention_days >= 365)
);

CREATE OR REPLACE FUNCTION public.retention_days_for(_company uuid, _data_type text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT r.retention_days FROM public.retention_policies r WHERE r.company_id = _company AND r.data_type = _data_type),
    CASE _data_type
      WHEN 'events' THEN 180 WHEN 'screenshots' THEN 30 WHEN 'usb_events' THEN 365
      WHEN 'alerts' THEN 365 WHEN 'sessions' THEN 365 WHEN 'audit_events' THEN 730
    END)
$$;
REVOKE EXECUTE ON FUNCTION public.retention_days_for(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retention_days_for(uuid, text) TO authenticated, service_role;

-- One row per retention run (platform-level, read by platform admins).
CREATE TABLE IF NOT EXISTS public.retention_runs (
  id          bigserial PRIMARY KEY,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'partial', 'failed')),
  counts      jsonb NOT NULL DEFAULT '{}'::jsonb,
  errors      text[] NOT NULL DEFAULT '{}'
);

-- ---------------------------------------------------------------------------
-- Screenshots: redaction marker, applied policy, retention deadline.
-- ---------------------------------------------------------------------------
ALTER TABLE public.screenshots ADD COLUMN IF NOT EXISTS redaction text NOT NULL DEFAULT 'none';
ALTER TABLE public.screenshots ADD COLUMN IF NOT EXISTS policy_id uuid;
ALTER TABLE public.screenshots ADD COLUMN IF NOT EXISTS retention_until timestamptz;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'screenshots_redaction_check') THEN
    ALTER TABLE public.screenshots ADD CONSTRAINT screenshots_redaction_check CHECK (redaction IN ('none', 'blurred'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS screenshots_company_ts_idx ON public.screenshots (company_id, ts DESC);
CREATE INDEX IF NOT EXISTS screenshots_retention_idx ON public.screenshots (retention_until) WHERE retention_until IS NOT NULL;

-- Evidence access: admin/manager/analyst only (viewer and auditor excluded).
DROP POLICY IF EXISTS "Company members can view screenshots" ON public.screenshots;
DROP POLICY IF EXISTS "Evidence roles can view screenshots" ON public.screenshots;
CREATE POLICY "Evidence roles can view screenshots" ON public.screenshots
  FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND public.has_any_role(ARRAY['admin', 'manager', 'analyst']::public.app_role[]));

-- Image bytes only via evidence-url (service role mints a short-lived signed URL and audits it).
DROP POLICY IF EXISTS "Company members can read own screenshot files" ON storage.objects;

DROP TRIGGER IF EXISTS audit_row_change ON public.screenshots;
CREATE TRIGGER audit_row_change AFTER DELETE ON public.screenshots
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();

-- ---------------------------------------------------------------------------
-- RLS + auditing for the new tables.
-- ---------------------------------------------------------------------------
ALTER TABLE public.screenshot_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoring_pauses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retention_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retention_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.screenshot_policies, public.monitoring_pauses, public.retention_policies, public.retention_runs FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.retention_runs FROM authenticated;

DROP POLICY IF EXISTS "Read screenshot policies" ON public.screenshot_policies;
CREATE POLICY "Read screenshot policies" ON public.screenshot_policies FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()));
DROP POLICY IF EXISTS "Admins manage screenshot policies" ON public.screenshot_policies;
CREATE POLICY "Admins manage screenshot policies" ON public.screenshot_policies FOR ALL TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

DROP POLICY IF EXISTS "Read monitoring pauses" ON public.monitoring_pauses;
CREATE POLICY "Read monitoring pauses" ON public.monitoring_pauses FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()));
DROP POLICY IF EXISTS "Managers request pauses" ON public.monitoring_pauses;
CREATE POLICY "Managers request pauses" ON public.monitoring_pauses FOR INSERT TO authenticated
  WITH CHECK (company_id = public.get_user_company_id(auth.uid())
              AND public.has_any_role(ARRAY['admin', 'manager']::public.app_role[]));
DROP POLICY IF EXISTS "Admins decide pauses" ON public.monitoring_pauses;
CREATE POLICY "Admins decide pauses" ON public.monitoring_pauses FOR UPDATE TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

DROP POLICY IF EXISTS "Read retention policies" ON public.retention_policies;
CREATE POLICY "Read retention policies" ON public.retention_policies FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()));
DROP POLICY IF EXISTS "Admins manage retention policies" ON public.retention_policies;
CREATE POLICY "Admins manage retention policies" ON public.retention_policies FOR ALL TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

DROP POLICY IF EXISTS "Platform admins read retention runs" ON public.retention_runs;
CREATE POLICY "Platform admins read retention runs" ON public.retention_runs FOR SELECT TO authenticated
  USING (public.is_platform_admin());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['screenshot_policies', 'monitoring_pauses'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS set_updated_at ON public.%I', t);
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['screenshot_policies', 'monitoring_pauses', 'retention_policies'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS audit_row_change ON public.%I', t);
    EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Service-side helpers used by agent-ingest and retention-run (service_role only).
-- ---------------------------------------------------------------------------

-- Effective screenshot decision for one device at one moment.
CREATE OR REPLACE FUNCTION public.screenshot_decision(_company uuid, _device_id text, _at timestamptz)
RETURNS TABLE (allowed boolean, reason text, policy_id uuid, blur_mode text, retention_days integer)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pol public.screenshot_policies%ROWTYPE;
  v_local timestamp;
BEGIN
  IF EXISTS (SELECT 1 FROM public.monitoring_pauses mp
             WHERE mp.company_id = _company AND mp.device_id = _device_id AND mp.status = 'approved'
               AND _at >= mp.starts_at AND _at < mp.ends_at) THEN
    RETURN QUERY SELECT false, 'paused'::text, NULL::uuid, 'none'::text, NULL::integer;
    RETURN;
  END IF;
  SELECT sp.* INTO pol
  FROM public.screenshot_policies sp
  LEFT JOIN public.devices d ON d.device_id = _device_id AND d.company_id = _company
  WHERE sp.company_id = _company
    AND (sp.scope_type = 'company'
      OR (sp.scope_type = 'device' AND sp.scope_id = _device_id)
      OR (sp.scope_type = 'department' AND sp.scope_id = d.department_id::text))
  ORDER BY CASE sp.scope_type WHEN 'device' THEN 0 WHEN 'department' THEN 1 ELSE 2 END
  LIMIT 1;
  IF NOT FOUND THEN
    -- No policy configured: previous behaviour (allowed), default retention.
    RETURN QUERY SELECT true, 'no_policy'::text, NULL::uuid, 'none'::text, public.retention_days_for(_company, 'screenshots');
    RETURN;
  END IF;
  IF NOT pol.enabled THEN
    RETURN QUERY SELECT false, 'disabled'::text, pol.id, pol.blur_mode, pol.retention_days;
    RETURN;
  END IF;
  v_local := _at AT TIME ZONE pol.timezone;
  IF NOT (extract(isodow FROM v_local)::smallint = ANY (pol.schedule_days)
          AND v_local::time >= pol.schedule_start AND v_local::time < pol.schedule_end) THEN
    RETURN QUERY SELECT false, 'outside_schedule'::text, pol.id, pol.blur_mode, pol.retention_days;
    RETURN;
  END IF;
  RETURN QUERY SELECT true, 'allowed'::text, pol.id, pol.blur_mode, pol.retention_days;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.screenshot_decision(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.screenshot_decision(uuid, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.device_paused(_company uuid, _device_id text, _at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.monitoring_pauses mp
                 WHERE mp.company_id = _company AND mp.device_id = _device_id AND mp.status = 'approved'
                   AND _at >= mp.starts_at AND _at < mp.ends_at)
$$;
REVOKE EXECUTE ON FUNCTION public.device_paused(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.device_paused(uuid, text, timestamptz) TO service_role;

-- Next batch of expired screenshots: explicit deadline, else company retention by capture time.
CREATE OR REPLACE FUNCTION public.expired_screenshots(_limit integer DEFAULT 200)
RETURNS TABLE (id uuid, company_id uuid, image_url text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.id, s.company_id, s.image_url
  FROM public.screenshots s
  WHERE COALESCE(s.retention_until,
                 to_timestamp(s.ts) + make_interval(days => public.retention_days_for(s.company_id, 'screenshots'))) < now()
  ORDER BY s.ts
  LIMIT LEAST(GREATEST(COALESCE(_limit, 200), 1), 1000)
$$;
REVOKE EXECUTE ON FUNCTION public.expired_screenshots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expired_screenshots(integer) TO service_role;

-- Batched row purge for non-file data, per company so the (company_id, time) indexes apply.
-- Returns rows deleted (0 when nothing is due). Retention deletions are summarised by the
-- caller in one audit row instead of one row each (monisys.retention flag).
CREATE OR REPLACE FUNCTION public.purge_expired_rows(_data_type text, _batch integer DEFAULT 5000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_batch   int := LEAST(GREATEST(COALESCE(_batch, 5000), 1), 50000);
  v_total   int := 0;
  v_n       int;
  v_company uuid;
  v_cutoff  timestamptz;
BEGIN
  IF _data_type NOT IN ('events', 'usb_events', 'alerts', 'sessions', 'audit_events') THEN
    RAISE EXCEPTION 'Unknown data type %', _data_type USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('monisys.retention', 'on', true);
  IF _data_type = 'audit_events' THEN
    PERFORM set_config('monisys.audit_purge', 'on', true);
  END IF;
  FOR v_company IN SELECT c.id FROM public.companies c ORDER BY c.id LOOP
    v_cutoff := now() - make_interval(days => public.retention_days_for(v_company, _data_type));
    IF _data_type IN ('events', 'usb_events', 'alerts') THEN
      EXECUTE format('DELETE FROM public.%1$I WHERE id IN (SELECT id FROM public.%1$I
                      WHERE company_id = $1 AND ts < $2 ORDER BY ts LIMIT $3)', _data_type)
        USING v_company, floor(extract(epoch FROM v_cutoff))::bigint, v_batch - v_total;
    ELSIF _data_type = 'sessions' THEN
      DELETE FROM public.sessions WHERE id IN (
        SELECT s.id FROM public.sessions s
        WHERE s.company_id = v_company AND s.status NOT IN ('active', 'idle') AND s.login_time < v_cutoff
        ORDER BY s.login_time LIMIT v_batch - v_total);
    ELSE
      DELETE FROM public.audit_events WHERE id IN (
        SELECT a.id FROM public.audit_events a
        WHERE a.company_id = v_company AND a.occurred_at < v_cutoff
        ORDER BY a.id LIMIT v_batch - v_total);
    END IF;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
    EXIT WHEN v_total >= v_batch;
  END LOOP;
  PERFORM set_config('monisys.audit_purge', 'off', true);
  PERFORM set_config('monisys.retention', 'off', true);
  RETURN v_total;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.purge_expired_rows(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_rows(text, integer) TO service_role;

-- Delete screenshot rows whose storage objects were already removed (called by retention-run).
CREATE OR REPLACE FUNCTION public.delete_screenshot_rows(_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_count int;
BEGIN
  IF COALESCE(cardinality(_ids), 0) > 1000 THEN
    RAISE EXCEPTION 'At most 1000 ids per call' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('monisys.retention', 'on', true);
  DELETE FROM public.screenshots s WHERE s.id = ANY (COALESCE(_ids, '{}'));
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('monisys.retention', 'off', true);
  RETURN v_count;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.delete_screenshot_rows(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_screenshot_rows(uuid[]) TO service_role;
