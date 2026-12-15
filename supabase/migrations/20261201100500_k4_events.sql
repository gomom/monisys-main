-- K4 (Kickidler gap analysis G9, G10): event rules, events, notification channels and the
-- delivery queue. The evaluator is in 20261201100600_k4_evaluator.sql; sending is done by the
-- notify-run Edge Function. Rulings in tasks/k4-events.md. Forward-only and idempotent.

-- ---------------------------------------------------------------------------
-- 1. Rule parameter validation (one place, used by a CHECK constraint)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.event_rule_params_valid(_type text, _p jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  mins numeric;
  keys text[];
  allowed text[];
  in_range boolean;
BEGIN
  IF _p IS NULL OR jsonb_typeof(_p) <> 'object' THEN
    RETURN false;
  END IF;
  SELECT array_agg(k ORDER BY k) INTO keys FROM jsonb_object_keys(_p) k;
  allowed := CASE _type
    WHEN 'absence' THEN '{}'::text[]
    WHEN 'late_start' THEN '{min_minutes}' WHEN 'early_departure' THEN '{min_minutes}' WHEN 'overtime' THEN '{min_minutes}'
    WHEN 'unproductive_day' THEN '{min_minutes}' WHEN 'unproductive_hour' THEN '{min_minutes}'
    WHEN 'low_productive_day' THEN '{max_minutes}' WHEN 'inactivity' THEN '{min_minutes}'
    WHEN 'category_day' THEN '{category,min_minutes}' WHEN 'category_hour' THEN '{category,min_minutes}'
    WHEN 'app_day' THEN '{app,min_minutes}' WHEN 'app_hour' THEN '{app,min_minutes}'
    WHEN 'site_visit' THEN '{domain}' WHEN 'title_keyword' THEN '{keyword}'
    ELSE NULL END;
  IF allowed IS NULL OR COALESCE(keys, '{}') <> allowed THEN
    RETURN false;
  END IF;
  IF _p ? 'min_minutes' OR _p ? 'max_minutes' THEN
    IF jsonb_typeof(COALESCE(_p -> 'min_minutes', _p -> 'max_minutes')) <> 'number' THEN RETURN false; END IF;
    mins := COALESCE(_p ->> 'min_minutes', _p ->> 'max_minutes')::numeric;
    IF mins <> floor(mins) THEN RETURN false; END IF;
    -- (A CASE inside an IF condition would end the condition at its first THEN.)
    in_range := CASE _type
      WHEN 'late_start' THEN mins BETWEEN 0 AND 600
      WHEN 'early_departure' THEN mins BETWEEN 0 AND 600
      WHEN 'overtime' THEN mins BETWEEN 1 AND 720
      WHEN 'inactivity' THEN mins BETWEEN 5 AND 600
      WHEN 'unproductive_hour' THEN mins BETWEEN 1 AND 60
      WHEN 'category_hour' THEN mins BETWEEN 1 AND 60
      WHEN 'app_hour' THEN mins BETWEEN 1 AND 60
      ELSE mins BETWEEN 1 AND 1440 END;
    IF NOT in_range THEN
      RETURN false;
    END IF;
  END IF;
  IF _p ? 'category' AND (jsonb_typeof(_p -> 'category') <> 'string' OR (_p ->> 'category') !~ '^[a-z0-9][a-z0-9 _-]{0,63}$') THEN
    RETURN false;
  END IF;
  IF _p ? 'app' AND (jsonb_typeof(_p -> 'app') <> 'string' OR length(btrim(_p ->> 'app')) NOT BETWEEN 1 AND 100) THEN
    RETURN false;
  END IF;
  IF _p ? 'domain' AND (jsonb_typeof(_p -> 'domain') <> 'string'
       OR (_p ->> 'domain') !~ '^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$'
       OR length(_p ->> 'domain') > 253) THEN
    RETURN false;
  END IF;
  IF _p ? 'keyword' AND (jsonb_typeof(_p -> 'keyword') <> 'string' OR length(btrim(_p ->> 'keyword')) NOT BETWEEN 2 AND 100) THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Notification channels (recipients are personal data: admins only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notification_channels (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  kind             text NOT NULL CHECK (kind IN ('email', 'webhook')),
  email_recipients text[] NOT NULL DEFAULT '{}',
  notify_managers  boolean NOT NULL DEFAULT false,
  webhook_url      text,
  webhook_secret   text,           -- never readable by clients (column privilege), shown once on rotation
  enabled          boolean NOT NULL DEFAULT true,
  created_by       uuid DEFAULT auth.uid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (cardinality(email_recipients) <= 20),
  CHECK (kind = 'webhook' OR webhook_url IS NULL),
  CHECK (kind = 'email' OR (webhook_url IS NOT NULL AND cardinality(email_recipients) = 0 AND NOT notify_managers))
);

CREATE OR REPLACE FUNCTION public.notification_channels_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE r text;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.kind IS DISTINCT FROM OLD.kind) THEN
    RAISE EXCEPTION 'Channel company and kind cannot change' USING ERRCODE = '22023';
  END IF;
  NEW.name := btrim(NEW.name);
  NEW.email_recipients := ARRAY(SELECT DISTINCT lower(btrim(x)) FROM unnest(NEW.email_recipients) x WHERE btrim(x) <> '' ORDER BY 1);
  FOREACH r IN ARRAY NEW.email_recipients LOOP
    IF length(r) > 254 OR r !~ '^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$' THEN
      RAISE EXCEPTION 'Invalid email address: %', left(r, 60) USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF NEW.kind = 'email' AND cardinality(NEW.email_recipients) = 0 AND NOT NEW.notify_managers THEN
    RAISE EXCEPTION 'An email channel needs recipients or "notify managers"' USING ERRCODE = '22023';
  END IF;
  IF NEW.kind = 'webhook' THEN
    NEW.webhook_url := btrim(NEW.webhook_url);
    IF length(NEW.webhook_url) > 500 OR NEW.webhook_url !~ '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^\s]*)?$' THEN
      RAISE EXCEPTION 'Webhook URL must be http(s)://host[:port]/path without credentials' USING ERRCODE = '22023';
    END IF;
    IF TG_OP = 'INSERT' OR NEW.webhook_secret IS NULL THEN
      NEW.webhook_secret := COALESCE(OLD.webhook_secret, encode(extensions.gen_random_bytes(32), 'hex'));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.notification_channels_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS notification_channels_guard ON public.notification_channels;
CREATE TRIGGER notification_channels_guard BEFORE INSERT OR UPDATE ON public.notification_channels
  FOR EACH ROW EXECUTE FUNCTION public.notification_channels_guard();

-- ---------------------------------------------------------------------------
-- 3. Rules and their targets
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.event_rules (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  type             text NOT NULL CHECK (type IN ('late_start', 'early_departure', 'absence', 'overtime', 'unproductive_day',
                     'low_productive_day', 'category_day', 'app_day', 'unproductive_hour', 'category_hour', 'app_hour',
                     'site_visit', 'inactivity', 'title_keyword')),
  params           jsonb NOT NULL DEFAULT '{}'::jsonb,
  severity         text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'critical')),
  enabled          boolean NOT NULL DEFAULT true,
  channel_ids      uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(channel_ids) <= 5),
  evaluated_until  timestamptz NOT NULL DEFAULT now(),          -- hour and event-based rules
  evaluated_day    date NOT NULL DEFAULT (now()::date - 1),      -- day rules: last attendance day done
  last_run_at      timestamptz,
  last_error       text,
  created_by       uuid DEFAULT auth.uid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (public.event_rule_params_valid(type, params))
);
CREATE INDEX IF NOT EXISTS event_rules_company_idx ON public.event_rules (company_id) WHERE enabled;

CREATE TABLE IF NOT EXISTS public.event_rule_targets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  rule_id     uuid NOT NULL REFERENCES public.event_rules(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('department', 'employee')),
  target_id   uuid NOT NULL,
  UNIQUE (rule_id, target_type, target_id)
);

CREATE OR REPLACE FUNCTION public.event_rules_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_tz text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'A rule cannot move to another company' USING ERRCODE = '22023';
  END IF;
  NEW.name := btrim(NEW.name);
  SELECT ARRAY(SELECT DISTINCT x FROM unnest(NEW.channel_ids) x ORDER BY x) INTO NEW.channel_ids;
  IF EXISTS (SELECT 1 FROM unnest(NEW.channel_ids) c
             WHERE NOT EXISTS (SELECT 1 FROM public.notification_channels n WHERE n.id = c AND n.company_id = NEW.company_id)) THEN
    RAISE EXCEPTION 'Channels must belong to the same company' USING ERRCODE = '22023';
  END IF;
  IF NEW.type = 'category_day' OR NEW.type = 'category_hour' THEN
    IF NOT EXISTS (SELECT 1 FROM public.activity_categories c WHERE c.company_id = NEW.company_id AND c.key = NEW.params ->> 'category') THEN
      RAISE EXCEPTION 'Unknown category %', NEW.params ->> 'category' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Start from now: no flood of historical events for a new rule.
    SELECT c.timezone INTO v_tz FROM public.companies c WHERE c.id = NEW.company_id;
    NEW.evaluated_until := now();
    NEW.evaluated_day := (now() AT TIME ZONE COALESCE(v_tz, 'UTC'))::date - 1;
  ELSIF NEW.type IS DISTINCT FROM OLD.type OR NEW.params IS DISTINCT FROM OLD.params THEN
    -- A changed condition applies from now on.
    NEW.evaluated_until := GREATEST(OLD.evaluated_until, now());
    NEW.last_error := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.event_rules_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS event_rules_guard ON public.event_rules;
CREATE TRIGGER event_rules_guard BEFORE INSERT OR UPDATE ON public.event_rules
  FOR EACH ROW EXECUTE FUNCTION public.event_rules_guard();

CREATE OR REPLACE FUNCTION public.event_rule_targets_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.event_rules r WHERE r.id = NEW.rule_id AND r.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Rule must belong to the same company' USING ERRCODE = '22023';
  END IF;
  IF NEW.target_type = 'department' AND NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = NEW.target_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Department must belong to the same company' USING ERRCODE = '22023';
  END IF;
  IF NEW.target_type = 'employee' AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.id = NEW.target_id AND e.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Employee must belong to the same company' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.event_rule_targets_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS event_rule_targets_guard ON public.event_rule_targets;
CREATE TRIGGER event_rule_targets_guard BEFORE INSERT OR UPDATE ON public.event_rule_targets
  FOR EACH ROW EXECUTE FUNCTION public.event_rule_targets_guard();

-- ---------------------------------------------------------------------------
-- 4. Events and deliveries
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  rule_id     uuid NOT NULL REFERENCES public.event_rules(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  occurred_at timestamptz NOT NULL,
  period_key  text NOT NULL CHECK (length(period_key) <= 64),
  details     jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(details) <= 2048),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, employee_id, period_key)
);
CREATE INDEX IF NOT EXISTS activity_events_company_time_idx ON public.activity_events (company_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS activity_events_employee_idx ON public.activity_events (employee_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id      uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  channel_id      uuid NOT NULL REFERENCES public.notification_channels(id) ON DELETE CASCADE,
  event_id        uuid REFERENCES public.activity_events(id) ON DELETE CASCADE,
  kind            text NOT NULL DEFAULT 'event' CHECK (kind IN ('event', 'test')),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_at      timestamptz,
  sent_at         timestamptz,
  last_error      text CHECK (last_error IS NULL OR length(last_error) <= 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'event') = (event_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS notification_deliveries_event_channel ON public.notification_deliveries (event_id, channel_id) WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notification_deliveries_due_idx ON public.notification_deliveries (next_attempt_at) WHERE status IN ('pending', 'sending');
CREATE INDEX IF NOT EXISTS notification_deliveries_channel_idx ON public.notification_deliveries (channel_id, sent_at DESC);

-- ---------------------------------------------------------------------------
-- 5. RLS, column privileges and audit
-- ---------------------------------------------------------------------------
ALTER TABLE public.notification_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_rule_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_channels, public.event_rules, public.event_rule_targets,
              public.activity_events, public.notification_deliveries FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.activity_events, public.notification_deliveries FROM authenticated;
-- The webhook secret is never readable or writable by clients (rotate_webhook_secret returns it once).
REVOKE SELECT, INSERT, UPDATE ON public.notification_channels FROM authenticated;
GRANT SELECT (id, company_id, name, kind, email_recipients, notify_managers, webhook_url, enabled, created_by, created_at, updated_at)
  ON public.notification_channels TO authenticated;
GRANT INSERT (company_id, name, kind, email_recipients, notify_managers, webhook_url, enabled)
  ON public.notification_channels TO authenticated;
GRANT UPDATE (name, email_recipients, notify_managers, webhook_url, enabled)
  ON public.notification_channels TO authenticated;
GRANT DELETE ON public.notification_channels TO authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_channels', 'event_rules', 'event_rule_targets'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Admins manage %1$s" ON public.%1$I', t);
    EXECUTE format('CREATE POLICY "Admins manage %1$s" ON public.%1$I FOR ALL TO authenticated
                    USING (company_id = public.get_user_company_id(auth.uid())
                           AND public.has_any_role(ARRAY[''admin'']::public.app_role[]))
                    WITH CHECK (company_id = public.get_user_company_id(auth.uid())
                                AND public.has_any_role(ARRAY[''admin'']::public.app_role[]))', t);
    EXECUTE format('DROP TRIGGER IF EXISTS audit_row_change ON public.%I', t);
    EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
  END LOOP;
END $$;
-- Rules (not channels) are visible to everyone who can see analytics, so they can read the events.
DROP POLICY IF EXISTS "Analytics members read event_rules" ON public.event_rules;
CREATE POLICY "Analytics members read event_rules" ON public.event_rules FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND public.has_any_role(ARRAY['admin', 'manager', 'analyst', 'viewer']::public.app_role[]));
DROP POLICY IF EXISTS "Scoped members read activity_events" ON public.activity_events;
CREATE POLICY "Scoped members read activity_events" ON public.activity_events FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.employee_in_scope(employee_id));
DROP POLICY IF EXISTS "Admins read deliveries" ON public.notification_deliveries;
CREATE POLICY "Admins read deliveries" ON public.notification_deliveries FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

DROP TRIGGER IF EXISTS set_updated_at ON public.event_rules;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.event_rules FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS set_updated_at ON public.notification_channels;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.notification_channels FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ---------------------------------------------------------------------------
-- 6. Admin RPCs
-- ---------------------------------------------------------------------------
-- New webhook secret, returned once. Audited through the row trigger (column name only).
CREATE OR REPLACE FUNCTION public.rotate_webhook_secret(_channel_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_secret text := encode(extensions.gen_random_bytes(32), 'hex');
BEGIN
  IF NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE public.notification_channels SET webhook_secret = v_secret
  WHERE id = _channel_id AND kind = 'webhook' AND company_id = public.get_user_company_id(auth.uid());
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Webhook channel not found' USING ERRCODE = '22023';
  END IF;
  RETURN v_secret;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.rotate_webhook_secret(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rotate_webhook_secret(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.send_test_notification(_channel_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_id bigint;
BEGIN
  IF NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.notification_deliveries (company_id, channel_id, kind)
  SELECT c.company_id, c.id, 'test' FROM public.notification_channels c
  WHERE c.id = _channel_id AND c.company_id = public.get_user_company_id(auth.uid())
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Channel not found' USING ERRCODE = '22023';
  END IF;
  PERFORM public._audit_insert(public.get_user_company_id(auth.uid()), auth.uid(), 'user', 'notification.test',
                               'notification_channels', _channel_id::text, 'success', NULL, '{}'::jsonb);
  RETURN v_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.send_test_notification(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_test_notification(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Report
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.events_report(
  _from timestamptz, _to timestamptz, _department_id uuid DEFAULT NULL, _rule_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.analytics_gate();
  v_scope   uuid[] := public.activity_scope_departments();
  v_depts   uuid[];
  v_tz      text;
  v_prev    timestamptz;
  v_result  jsonb;
BEGIN
  IF _from IS NULL OR _to IS NULL OR _to <= _from THEN
    RAISE EXCEPTION 'A valid time range is required' USING ERRCODE = '22023';
  END IF;
  IF _to - _from > interval '366 days' THEN
    RAISE EXCEPTION 'Time range must not exceed 366 days' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(_rule_ids), 0) > 100 THEN
    RAISE EXCEPTION 'At most 100 rules per request' USING ERRCODE = '22023';
  END IF;
  SELECT c.timezone INTO v_tz FROM public.companies c WHERE c.id = v_company;
  v_tz := COALESCE(v_tz, 'UTC');
  v_depts := public.analytics_department_filter(v_company, _department_id, v_scope);
  v_prev := _from - (_to - _from);

  WITH ev AS (
    SELECT a.*, (a.occurred_at >= _from) AS cur, e.full_name, e.department_id AS dept, r.name AS rule_name, r.type AS rule_type, r.severity
    FROM public.activity_events a
    JOIN public.employees e ON e.id = a.employee_id
    JOIN public.event_rules r ON r.id = a.rule_id
    WHERE a.company_id = v_company AND a.occurred_at >= v_prev AND a.occurred_at < _to
      AND (v_scope IS NULL OR e.department_id = ANY (v_scope))
      AND (v_depts IS NULL OR e.department_id = ANY (v_depts))
      AND (_rule_ids IS NULL OR a.rule_id = ANY (_rule_ids))
  )
  SELECT jsonb_build_object(
    'timezone', v_tz,
    'total', (SELECT count(*) FROM ev WHERE cur),
    'previous_total', (SELECT count(*) FROM ev WHERE NOT cur),
    'by_day', COALESCE((SELECT jsonb_agg(x ORDER BY x.day) FROM (
        SELECT to_char(ev.occurred_at AT TIME ZONE v_tz, 'YYYY-MM-DD') AS day, count(*) AS count FROM ev WHERE cur GROUP BY 1) x), '[]'::jsonb),
    'by_rule', COALESCE((SELECT jsonb_agg(x ORDER BY x.count DESC, x.name) FROM (
        SELECT ev.rule_id, max(ev.rule_name) AS name, max(ev.rule_type) AS type, max(ev.severity) AS severity,
               count(*) FILTER (WHERE cur) AS count, count(*) FILTER (WHERE NOT cur) AS previous_count
        FROM ev GROUP BY ev.rule_id HAVING count(*) FILTER (WHERE cur) > 0) x), '[]'::jsonb),
    'by_employee', COALESCE((SELECT jsonb_agg(x ORDER BY x.count DESC, x.name) FROM (
        SELECT ev.employee_id, max(ev.full_name) AS name, max(ev.dept::text)::uuid AS department_id,
               count(*) FILTER (WHERE cur) AS count, count(*) FILTER (WHERE NOT cur) AS previous_count
        FROM ev GROUP BY ev.employee_id HAVING count(*) FILTER (WHERE cur) > 0 ORDER BY 4 DESC LIMIT 50) x), '[]'::jsonb),
    'events', COALESCE((SELECT jsonb_agg(x ORDER BY x.occurred_at DESC) FROM (
        SELECT ev.id, ev.occurred_at, ev.employee_id, ev.full_name AS employee_name, ev.rule_id, ev.rule_name, ev.rule_type,
               ev.severity, ev.details
        FROM ev WHERE cur ORDER BY ev.occurred_at DESC LIMIT 500) x), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.events_report(timestamptz, timestamptz, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.events_report(timestamptz, timestamptz, uuid, uuid[]) TO authenticated;

-- ---------------------------------------------------------------------------
-- 8. Delivery queue for notify-run (service role only)
-- ---------------------------------------------------------------------------
-- Claims due deliveries (and ones stuck in 'sending' for over 10 minutes), oldest first, at most
-- _limit, skipping rows another worker holds. Returns everything needed to send, including the
-- resolved manager recipients. Channels over 20 sent emails in the last hour are left for later.
CREATE OR REPLACE FUNCTION public.claim_notification_deliveries(_limit integer DEFAULT 200)
RETURNS TABLE (
  delivery_id bigint, kind text, attempts integer, company_id uuid, company_name text, timezone text,
  channel_id uuid, channel_name text, channel_kind text, recipients text[], webhook_url text, webhook_secret text,
  event_id uuid, occurred_at timestamptz, employee_name text, rule_name text, rule_type text, severity text, details jsonb)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH due AS (
    SELECT d.id FROM public.notification_deliveries d
    JOIN public.notification_channels c ON c.id = d.channel_id
    WHERE c.enabled
      AND ((d.status = 'pending' AND d.next_attempt_at <= now())
           OR (d.status = 'sending' AND d.claimed_at < now() - interval '10 minutes'))
      AND (c.kind <> 'email' OR (SELECT count(DISTINCT x.sent_at) FROM public.notification_deliveries x
                                 WHERE x.channel_id = c.id AND x.status = 'sent' AND x.sent_at > now() - interval '1 hour') < 20)
    ORDER BY d.next_attempt_at, d.id
    LIMIT LEAST(GREATEST(COALESCE(_limit, 200), 1), 1000)
    FOR UPDATE OF d SKIP LOCKED
  ), claimed AS (
    UPDATE public.notification_deliveries d SET status = 'sending', claimed_at = now()
    FROM due WHERE d.id = due.id
    RETURNING d.*
  )
  SELECT cl.id, cl.kind, cl.attempts, cl.company_id, co.name, co.timezone,
         c.id, c.name, c.kind,
         CASE WHEN c.kind = 'email' THEN ARRAY(
           SELECT DISTINCT r FROM (
             SELECT unnest(c.email_recipients) AS r
             UNION ALL
             -- Managers whose role covers the employee's department (or the whole company).
             SELECT lower(p.email) FROM public.user_roles ur
             JOIN public.profiles p ON p.user_id = ur.user_id AND p.status = 'approved' AND p.company_id = cl.company_id
             WHERE c.notify_managers AND e.id IS NOT NULL AND ur.role = 'manager'
               AND (ur.company_id IS NULL OR ur.company_id = cl.company_id)
               AND (ur.department_id IS NULL OR ur.department_id IN (
                     WITH RECURSIVE up AS (
                       SELECT d0.id, d0.parent_id, 0 AS depth FROM public.departments d0 WHERE d0.id = e.department_id
                       UNION ALL
                       SELECT d1.id, d1.parent_id, up.depth + 1 FROM public.departments d1 JOIN up ON d1.id = up.parent_id WHERE up.depth < 8)
                     SELECT up.id FROM up))
               AND p.email IS NOT NULL
           ) s WHERE r IS NOT NULL AND r <> '' ORDER BY 1) END,
         c.webhook_url, c.webhook_secret,
         ev.id, ev.occurred_at, e.full_name, r.name, r.type, r.severity, ev.details
  FROM claimed cl
  JOIN public.notification_channels c ON c.id = cl.channel_id
  JOIN public.companies co ON co.id = cl.company_id
  LEFT JOIN public.activity_events ev ON ev.id = cl.event_id
  LEFT JOIN public.employees e ON e.id = ev.employee_id
  LEFT JOIN public.event_rules r ON r.id = ev.rule_id
  ORDER BY c.id, ev.occurred_at NULLS FIRST, cl.id
$$;
REVOKE EXECUTE ON FUNCTION public.claim_notification_deliveries(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_deliveries(integer) TO service_role;

-- Records the outcome of a send. Failures back off 1, 2, 4, 8, 16 minutes; the 6th failure is final.
CREATE OR REPLACE FUNCTION public.complete_notification_deliveries(_ids bigint[], _ok boolean, _error text DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_n int;
BEGIN
  IF COALESCE(cardinality(_ids), 0) = 0 THEN
    RETURN 0;
  END IF;
  IF cardinality(_ids) > 1000 OR _ok IS NULL THEN
    RAISE EXCEPTION 'ids (at most 1000) and outcome are required' USING ERRCODE = '22023';
  END IF;
  IF _ok THEN
    UPDATE public.notification_deliveries
       SET status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = NULL
     WHERE id = ANY (_ids) AND status = 'sending';
  ELSE
    UPDATE public.notification_deliveries
       SET attempts = attempts + 1,
           status = CASE WHEN attempts + 1 >= 6 THEN 'failed' ELSE 'pending' END,
           next_attempt_at = now() + make_interval(mins => power(2, LEAST(attempts, 10))::int),
           last_error = left(COALESCE(_error, 'unknown error'), 300)
     WHERE id = ANY (_ids) AND status = 'sending';
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.complete_notification_deliveries(bigint[], boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_notification_deliveries(bigint[], boolean, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 9. Retention: events and deliveries follow the Alerts retention setting.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purge_activity_events(_batch integer DEFAULT 5000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_batch int := LEAST(GREATEST(COALESCE(_batch, 5000), 1), 50000);
  v_total int := 0;
  v_n int;
  v_company uuid;
  v_cutoff timestamptz;
BEGIN
  PERFORM set_config('monisys.retention', 'on', true);
  FOR v_company IN SELECT c.id FROM public.companies c ORDER BY c.id LOOP
    v_cutoff := now() - make_interval(days => public.retention_days_for(v_company, 'alerts'));
    DELETE FROM public.notification_deliveries WHERE id IN (
      SELECT d.id FROM public.notification_deliveries d
      WHERE d.company_id = v_company AND d.created_at < v_cutoff AND d.status IN ('sent', 'failed')
      ORDER BY d.id LIMIT v_batch - v_total);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
    EXIT WHEN v_total >= v_batch;
    DELETE FROM public.activity_events WHERE id IN (
      SELECT a.id FROM public.activity_events a
      WHERE a.company_id = v_company AND a.occurred_at < v_cutoff
      ORDER BY a.occurred_at LIMIT v_batch - v_total);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
    EXIT WHEN v_total >= v_batch;
  END LOOP;
  PERFORM set_config('monisys.retention', 'off', true);
  RETURN v_total;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.purge_activity_events(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_activity_events(integer) TO service_role;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('activity-events-retention', '17 * * * *', 'SELECT public.purge_activity_events(5000)');
  END IF;
END $$;
