-- Roadmap Phase 2: append-only, hash-chained audit log of sensitive actions.
-- Records actor, company, action, target, time and outcome. Never secrets or field values;
-- `details` carries only small structured metadata (counts, filters' shape, column names).

-- ---------------------------------------------------------------------------
-- Role helper scoped to the caller's own company (has_role() is not company-scoped).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_any_role(_roles public.app_role[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.profiles p ON p.user_id = ur.user_id
    WHERE ur.user_id = auth.uid()
      AND ur.role = ANY (_roles)
      AND p.status = 'approved'
      AND (ur.company_id IS NULL OR ur.company_id = p.company_id)
  )
$$;
REVOKE EXECUTE ON FUNCTION public.has_any_role(public.app_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_any_role(public.app_role[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_events (
  id          bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  company_id  uuid,                    -- no FK: audit rows must outlive deleted companies
  actor_id    uuid,                    -- auth user id; NULL for system/service actors
  actor_kind  text NOT NULL CHECK (actor_kind IN ('user', 'service', 'agent', 'system')),
  action      text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$' AND length(action) <= 64),
  target_type text CHECK (target_type IS NULL OR (target_type ~ '^[a-z][a-z0-9_]*$' AND length(target_type) <= 64)),
  target_id   text CHECK (target_id IS NULL OR length(target_id) <= 256),
  outcome     text NOT NULL CHECK (outcome IN ('success', 'denied', 'error')),
  purpose     text CHECK (purpose IS NULL OR length(purpose) <= 500),
  details     jsonb NOT NULL DEFAULT '{}'::jsonb
              CHECK (jsonb_typeof(details) = 'object' AND pg_column_size(details) <= 8192),
  prev_hash   text,
  hash        text NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_company_time_idx ON public.audit_events (company_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_action_idx ON public.audit_events (company_id, action, occurred_at DESC);

-- Supabase default privileges grant ALL on new tables to API roles: take writes away.
REVOKE ALL ON public.audit_events FROM anon, authenticated, service_role;
GRANT SELECT ON public.audit_events TO authenticated, service_role;
REVOKE ALL ON SEQUENCE public.audit_events_id_seq FROM anon, authenticated, service_role;

ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins and auditors read own company audit" ON public.audit_events;
CREATE POLICY "Admins and auditors read own company audit" ON public.audit_events
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin()
    OR (company_id = public.get_user_company_id(auth.uid())
        AND public.has_any_role(ARRAY['admin', 'auditor']::public.app_role[]))
  );

-- Rows are immutable. Deletion only by the retention purge, which sets a transaction flag.
CREATE OR REPLACE FUNCTION public.audit_events_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('monisys.audit_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_events is append-only' USING ERRCODE = '42501';
END;
$$;
DROP TRIGGER IF EXISTS audit_events_immutable ON public.audit_events;
CREATE TRIGGER audit_events_immutable
  BEFORE UPDATE OR DELETE ON public.audit_events
  FOR EACH ROW EXECUTE FUNCTION public.audit_events_immutable();

-- ---------------------------------------------------------------------------
-- Insert path (the only one). A global advisory lock serialises the hash chain. Timestamps are
-- hashed as epoch text so verification does not depend on session TimeZone/DateStyle.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._audit_insert(
  _company_id uuid, _actor_id uuid, _actor_kind text, _action text,
  _target_type text, _target_id text, _outcome text, _purpose text, _details jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev text;
  v_id   bigint;
  v_at   timestamptz := clock_timestamp();
  v_details jsonb := COALESCE(_details, '{}'::jsonb);
BEGIN
  IF jsonb_typeof(v_details) <> 'object' THEN
    RAISE EXCEPTION 'audit details must be a JSON object' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('monisys.audit_events.chain'));
  SELECT hash INTO v_prev FROM public.audit_events ORDER BY id DESC LIMIT 1;
  v_id := nextval('public.audit_events_id_seq');
  INSERT INTO public.audit_events
    (id, occurred_at, company_id, actor_id, actor_kind, action, target_type, target_id, outcome, purpose, details, prev_hash, hash)
  VALUES
    (v_id, v_at, _company_id, _actor_id, _actor_kind, _action, _target_type, left(_target_id, 256), _outcome,
     NULLIF(left(btrim(COALESCE(_purpose, '')), 500), ''), v_details, v_prev,
     encode(sha256(convert_to(concat_ws('|', COALESCE(v_prev, ''), v_id, extract(epoch FROM v_at)::text, _company_id, _actor_id, _actor_kind,
                                         _action, _target_type, _target_id, _outcome, _purpose, v_details::text), 'UTF8')), 'hex'));
  RETURN v_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._audit_insert(uuid, uuid, text, text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Called by the console for client-side actions. Actor and company come from the session,
-- never from arguments; only a fixed list of client-originated actions is accepted.
CREATE OR REPLACE FUNCTION public.log_audit_event(
  _action text, _target_type text DEFAULT NULL, _target_id text DEFAULT NULL,
  _outcome text DEFAULT 'success', _purpose text DEFAULT NULL, _details jsonb DEFAULT '{}'::jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
BEGIN
  IF auth.uid() IS NULL OR v_company IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF _action NOT IN ('activity.export', 'report.export', 'audit.export') THEN
    RAISE EXCEPTION 'Action % cannot be logged by clients', _action USING ERRCODE = '22023';
  END IF;
  RETURN public._audit_insert(v_company, auth.uid(), 'user', _action, _target_type, _target_id, _outcome, _purpose, _details);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.log_audit_event(text, text, text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_audit_event(text, text, text, text, text, jsonb) TO authenticated;

-- Called by Edge Functions (service role) after they authenticated the actor themselves.
CREATE OR REPLACE FUNCTION public.log_audit_event_service(
  _company_id uuid, _actor_id uuid, _actor_kind text, _action text,
  _target_type text DEFAULT NULL, _target_id text DEFAULT NULL, _outcome text DEFAULT 'success',
  _purpose text DEFAULT NULL, _details jsonb DEFAULT '{}'::jsonb)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public._audit_insert(_company_id, _actor_id, _actor_kind, _action, _target_type, _target_id, _outcome, _purpose, _details)
$$;
REVOKE EXECUTE ON FUNCTION public.log_audit_event_service(uuid, uuid, text, text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_audit_event_service(uuid, uuid, text, text, text, text, text, text, jsonb) TO service_role;

-- Generic row-change auditing for configuration tables: logs which columns changed, not values.
CREATE OR REPLACE FUNCTION public.audit_row_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_row jsonb := COALESCE(v_new, v_old);
  v_changed text[];
  v_company uuid;
BEGIN
  -- Bulk retention deletes are summarised by retention-run in a single audit row.
  IF current_setting('monisys.retention', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(k ORDER BY k) INTO v_changed
    FROM jsonb_object_keys(v_new) k
    -- Bookkeeping timestamps (agent check-ins, touch triggers) are not security changes.
    WHERE v_new -> k IS DISTINCT FROM v_old -> k AND k NOT IN ('updated_at', 'last_used_at', 'last_seen');
    IF v_changed IS NULL THEN RETURN NEW; END IF;
  END IF;
  BEGIN
    v_company := NULLIF(v_row ->> 'company_id', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    v_company := NULL;
  END;
  PERFORM public._audit_insert(
    v_company, auth.uid(), CASE WHEN auth.uid() IS NULL THEN 'service' ELSE 'user' END,
    TG_TABLE_NAME || '.' || lower(TG_OP), TG_TABLE_NAME, v_row ->> 'id', 'success', NULL,
    jsonb_strip_nulls(jsonb_build_object('changed_columns', to_jsonb(v_changed))));
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.audit_row_change() FROM PUBLIC, anon, authenticated;

-- Existing security-relevant tables.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_roles', 'agent_keys', 'settings', 'app_rules', 'usb_blocked_devices'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS audit_row_change ON public.%I', t);
      EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
                      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
    END IF;
  END LOOP;
END $$;

-- Integrity check: returns the first row whose stored hash does not match its recomputation
-- or whose prev_hash does not match the previous row (NULL result = chain intact).
CREATE OR REPLACE FUNCTION public.verify_audit_chain(_from_id bigint DEFAULT NULL, _max_rows int DEFAULT 100000)
RETURNS TABLE (broken_id bigint, reason text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r record;
  v_prev text := NULL;
  v_first boolean := true;
BEGIN
  IF NOT (public.is_platform_admin() OR public.has_any_role(ARRAY['admin', 'auditor']::public.app_role[])) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  FOR r IN
    SELECT * FROM public.audit_events
    WHERE _from_id IS NULL OR id >= _from_id
    ORDER BY id
    LIMIT LEAST(GREATEST(COALESCE(_max_rows, 100000), 1), 1000000)
  LOOP
    IF NOT v_first AND r.prev_hash IS DISTINCT FROM v_prev THEN
      broken_id := r.id; reason := 'prev_hash mismatch'; RETURN NEXT; RETURN;
    END IF;
    IF r.hash <> encode(sha256(convert_to(concat_ws('|', COALESCE(r.prev_hash, ''), r.id, extract(epoch FROM r.occurred_at)::text, r.company_id,
          r.actor_id, r.actor_kind, r.action, r.target_type, r.target_id, r.outcome, r.purpose, r.details::text), 'UTF8')), 'hex') THEN
      broken_id := r.id; reason := 'hash mismatch'; RETURN NEXT; RETURN;
    END IF;
    v_prev := r.hash;
    v_first := false;
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.verify_audit_chain(bigint, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_audit_chain(bigint, int) TO authenticated;
