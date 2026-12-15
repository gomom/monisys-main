-- Roadmap Phase 3: DLP policy model, change history, two-person approval, signed bundles.
-- Validation lives in the database (defense in depth) and in supabase/functions/_shared/policy.ts.
-- Enforceability: `block` is accepted only for removable-media rules and `quarantine` only for
-- removable-media file rules, matching what agents can enforce (see docs/policy-agent-subset.md).
-- `require_approval` is rejected until an agent can hold a transfer pending a decision.

CREATE OR REPLACE FUNCTION public.dlp_conditions_valid(_c jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  k text;
  v jsonb;
  el jsonb;
  allowed constant text[] := ARRAY['apps', 'domains', 'file_types', 'event_types', 'removable_media', 'data_classes', 'destinations'];
BEGIN
  IF _c IS NULL OR jsonb_typeof(_c) <> 'object' OR _c = '{}'::jsonb THEN
    RETURN false;
  END IF;
  FOR k, v IN SELECT * FROM jsonb_each(_c) LOOP
    IF NOT (k = ANY (allowed)) THEN RETURN false; END IF;
    IF k = 'removable_media' THEN
      IF jsonb_typeof(v) <> 'boolean' THEN RETURN false; END IF;
    ELSE
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) = 0 OR jsonb_array_length(v) > 100 THEN RETURN false; END IF;
      FOR el IN SELECT * FROM jsonb_array_elements(v) LOOP
        IF jsonb_typeof(el) <> 'string' OR length(el #>> '{}') NOT BETWEEN 1 AND 256 THEN RETURN false; END IF;
        IF k = 'file_types' AND (el #>> '{}') !~ '^[a-z0-9]{1,16}$' THEN RETURN false; END IF;
        IF k = 'event_types' AND (el #>> '{}') !~ '^[a-z][a-z0-9_]{0,31}$' THEN RETURN false; END IF;
        IF k = 'domains' AND (el #>> '{}') !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$' THEN RETURN false; END IF;
        IF k = 'destinations' AND (el #>> '{}') NOT IN ('removable_media', 'web', 'cloud_storage', 'email', 'print', 'network_share') THEN RETURN false; END IF;
        IF k = 'data_classes' AND (el #>> '{}') !~ '^[a-z][a-z0-9_]{0,63}$' THEN RETURN false; END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;

CREATE TABLE IF NOT EXISTS public.dlp_policies (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  description    text CHECK (description IS NULL OR length(description) <= 1000),
  enabled        boolean NOT NULL DEFAULT false,
  scope_type     text NOT NULL DEFAULT 'company' CHECK (scope_type IN ('company', 'department', 'device', 'user')),
  scope_ids      text[] NOT NULL DEFAULT '{}' CHECK (cardinality(scope_ids) <= 500),
  priority       integer NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 10000),
  conditions     jsonb NOT NULL CHECK (public.dlp_conditions_valid(conditions)),
  action         text NOT NULL CHECK (action IN ('monitor', 'notify', 'warn', 'block', 'quarantine')),
  severity       text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  effective_from timestamptz,
  effective_to   timestamptz,
  version        integer NOT NULL DEFAULT 1,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'active', 'retired')),
  created_by     uuid DEFAULT auth.uid(),
  updated_by     uuid DEFAULT auth.uid(),
  approved_by    uuid,
  approved_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope_type = 'company') = (cardinality(scope_ids) = 0)),
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to > effective_from),
  -- Only enforceable rule forms may block/quarantine. IS NOT DISTINCT FROM: a missing key must
  -- fail the check (a plain "=" yields NULL, and CHECK treats NULL as passing).
  CONSTRAINT dlp_policies_block_enforceable
    CHECK (action <> 'block' OR (conditions -> 'removable_media') IS NOT DISTINCT FROM 'true'::jsonb),
  CONSTRAINT dlp_policies_quarantine_enforceable
    CHECK (action <> 'quarantine' OR ((conditions -> 'removable_media') IS NOT DISTINCT FROM 'true'::jsonb
                                      AND conditions ? 'file_types'))
);
CREATE INDEX IF NOT EXISTS dlp_policies_company_idx ON public.dlp_policies (company_id, status, priority);

CREATE TABLE IF NOT EXISTS public.dlp_policy_history (
  id          bigserial PRIMARY KEY,
  policy_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  version     integer NOT NULL,
  change_type text NOT NULL CHECK (change_type IN ('created', 'updated', 'approved', 'retired', 'deleted')),
  changed_by  uuid,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  snapshot    jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS dlp_policy_history_policy_idx ON public.dlp_policy_history (policy_id, id DESC);

-- Signed bundles: one row per distinct (company, content hash). Signing happens in the
-- policy-bundle Edge Function; the private key never touches the database.
CREATE TABLE IF NOT EXISTS public.policy_bundles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  version      bigint NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  payload      text NOT NULL,          -- canonical JSON exactly as signed
  signature    text NOT NULL,          -- base64 Ed25519 signature over payload
  key_id       text NOT NULL,
  issued_at    timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  UNIQUE (company_id, version),
  UNIQUE (company_id, content_hash)
);

-- Material change handling: version bump, approval reset for high-impact actions.
CREATE OR REPLACE FUNCTION public.dlp_policy_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_high boolean;
BEGIN
  v_high := NEW.action IN ('block', 'quarantine');
  NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
    NEW.created_by := COALESCE(auth.uid(), NEW.created_by);
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    -- Low-impact rules may be created active; high-impact ones always wait for approval.
    IF v_high AND NEW.status = 'active' THEN
      NEW.status := 'pending_approval';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.company_id <> OLD.company_id THEN
    RAISE EXCEPTION 'Policy company cannot change' USING ERRCODE = '42501';
  END IF;
  -- Approval fields are only written by approve_dlp_policy().
  IF current_setting('monisys.policy_approval', true) IS DISTINCT FROM 'on' THEN
    NEW.approved_by := OLD.approved_by;
    NEW.approved_at := OLD.approved_at;
  END IF;
  IF (NEW.conditions, NEW.action, NEW.scope_type, NEW.scope_ids, NEW.priority, NEW.enabled, NEW.severity,
      NEW.effective_from, NEW.effective_to)
     IS DISTINCT FROM
     (OLD.conditions, OLD.action, OLD.scope_type, OLD.scope_ids, OLD.priority, OLD.enabled, OLD.severity,
      OLD.effective_from, OLD.effective_to) THEN
    NEW.version := OLD.version + 1;
    IF v_high AND NEW.status = 'active' THEN
      NEW.status := 'pending_approval';
      NEW.approved_by := NULL;
      NEW.approved_at := NULL;
    END IF;
  ELSE
    NEW.version := OLD.version;
  END IF;
  -- Activating a high-impact policy needs the approval path.
  IF v_high AND NEW.status = 'active' AND OLD.status <> 'active'
     AND current_setting('monisys.policy_approval', true) IS DISTINCT FROM 'on' THEN
    NEW.status := 'pending_approval';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS dlp_policy_before_write ON public.dlp_policies;
CREATE TRIGGER dlp_policy_before_write BEFORE INSERT OR UPDATE ON public.dlp_policies
  FOR EACH ROW EXECUTE FUNCTION public.dlp_policy_before_write();

CREATE OR REPLACE FUNCTION public.dlp_policy_history_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.dlp_policies%ROWTYPE := COALESCE(NEW, OLD);
  v_type text;
BEGIN
  v_type := CASE
    WHEN TG_OP = 'INSERT' THEN 'created'
    WHEN TG_OP = 'DELETE' THEN 'deleted'
    WHEN NEW.status = 'active' AND OLD.status <> 'active' THEN 'approved'
    WHEN NEW.status = 'retired' AND OLD.status <> 'retired' THEN 'retired'
    ELSE 'updated' END;
  INSERT INTO public.dlp_policy_history (policy_id, company_id, version, change_type, changed_by, snapshot)
  VALUES (v_row.id, v_row.company_id, v_row.version, v_type, auth.uid(), to_jsonb(v_row));
  RETURN COALESCE(NEW, OLD);
END;
$$;
DROP TRIGGER IF EXISTS dlp_policy_history_write ON public.dlp_policies;
CREATE TRIGGER dlp_policy_history_write AFTER INSERT OR UPDATE OR DELETE ON public.dlp_policies
  FOR EACH ROW EXECUTE FUNCTION public.dlp_policy_history_write();

DROP TRIGGER IF EXISTS set_updated_at ON public.dlp_policies;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.dlp_policies
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS audit_row_change ON public.dlp_policies;
CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.dlp_policies
  FOR EACH ROW EXECUTE FUNCTION public.audit_row_change();

-- Two-person rule: an admin other than the last editor approves; low-impact rules may be
-- activated directly by their editor through this same function.
CREATE OR REPLACE FUNCTION public.approve_dlp_policy(_policy_id uuid, _expected_version integer)
RETURNS public.dlp_policies
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  pol public.dlp_policies%ROWTYPE;
BEGIN
  IF NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Admin role required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO pol FROM public.dlp_policies
  WHERE id = _policy_id AND company_id = public.get_user_company_id(auth.uid())
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Policy not found' USING ERRCODE = 'P0002';
  END IF;
  IF pol.version <> _expected_version THEN
    -- PT409 = HTTP 409 via PostgREST (40001 would be retried by PostgREST as a serialization failure).
    RAISE EXCEPTION 'Policy changed since it was reviewed (version % != %)', pol.version, _expected_version USING ERRCODE = 'PT409';
  END IF;
  IF pol.status NOT IN ('draft', 'pending_approval') THEN
    RAISE EXCEPTION 'Only draft or pending policies can be activated' USING ERRCODE = '22023';
  END IF;
  IF pol.action IN ('block', 'quarantine') AND auth.uid() IS NOT DISTINCT FROM pol.updated_by THEN
    RAISE EXCEPTION 'High-impact policies need approval by a different admin' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('monisys.policy_approval', 'on', true);
  UPDATE public.dlp_policies
     SET status = 'active', approved_by = auth.uid(), approved_at = now()
   WHERE id = pol.id
  RETURNING * INTO pol;
  PERFORM set_config('monisys.policy_approval', 'off', true);
  RETURN pol;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.approve_dlp_policy(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_dlp_policy(uuid, integer) TO authenticated;

-- RLS
ALTER TABLE public.dlp_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dlp_policy_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_bundles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dlp_policies, public.dlp_policy_history, public.policy_bundles FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.dlp_policy_history, public.policy_bundles FROM authenticated;

DROP POLICY IF EXISTS "Read DLP policies" ON public.dlp_policies;
CREATE POLICY "Read DLP policies" ON public.dlp_policies FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND public.has_any_role(ARRAY['admin', 'manager', 'analyst', 'auditor']::public.app_role[]));
DROP POLICY IF EXISTS "Admins write DLP policies" ON public.dlp_policies;
CREATE POLICY "Admins write DLP policies" ON public.dlp_policies FOR ALL TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]))
  WITH CHECK (company_id = public.get_user_company_id(auth.uid()) AND public.has_any_role(ARRAY['admin']::public.app_role[]));

DROP POLICY IF EXISTS "Read DLP policy history" ON public.dlp_policy_history;
CREATE POLICY "Read DLP policy history" ON public.dlp_policy_history FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND public.has_any_role(ARRAY['admin', 'auditor']::public.app_role[]));

DROP POLICY IF EXISTS "Read policy bundles" ON public.policy_bundles;
CREATE POLICY "Read policy bundles" ON public.policy_bundles FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid())
         AND public.has_any_role(ARRAY['admin', 'auditor']::public.app_role[]));

-- Agent-reported policy status (version + state) lives on the device row.
ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS policy_version bigint;
ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS policy_status text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_policy_status_check') THEN
    ALTER TABLE public.devices ADD CONSTRAINT devices_policy_status_check
      CHECK (policy_status IS NULL OR policy_status IN ('unavailable', 'invalid', 'stale', 'enforced'));
  END IF;
END $$;
