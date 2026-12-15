-- Settings Phase 2 (docs/ideas/settings-redesign.md; rulings in tasks/settings-phase2.md):
-- high-risk changes need a reason, which is stored in the hash-chained audit log.
-- The console sends the reason with the change (header x-change-reason, base64 UTF-8); SQL callers
-- may set monisys.change_reason. Forward-only, idempotent.

-- ---------------------------------------------------------------------------
-- 1. The reason attached to the current request, or NULL.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.change_reason()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_raw text;
  v_text text;
BEGIN
  v_text := NULLIF(btrim(current_setting('monisys.change_reason', true)), '');
  IF v_text IS NULL THEN
    BEGIN
      v_raw := NULLIF(current_setting('request.headers', true), '')::jsonb ->> 'x-change-reason';
      IF v_raw IS NOT NULL AND length(v_raw) <= 2000 THEN
        v_text := convert_from(decode(v_raw, 'base64'), 'UTF8');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_text := NULL;   -- malformed header: treated as no reason (guards then refuse)
    END;
  END IF;
  -- No control characters; at most 500 characters (the audit column's limit).
  v_text := NULLIF(btrim(regexp_replace(COALESCE(v_text, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  RETURN left(v_text, 500);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.change_reason() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.change_reason() TO authenticated, service_role;

-- Raises unless a console user's change carries a reason of 5+ characters. Changes not made as a
-- console user (service role, jobs, SECURITY DEFINER functions, sign-up) are exempt.
CREATE OR REPLACE FUNCTION public.require_change_reason(_what text)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user <> 'authenticated' THEN
    RETURN;
  END IF;
  IF length(COALESCE(public.change_reason(), '')) < 5 THEN
    RAISE EXCEPTION 'A reason is required to %', _what
      USING ERRCODE = '22023', HINT = 'change_reason_required';
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.require_change_reason(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.require_change_reason(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The row audit trigger stores the reason as the entry's purpose.
-- ---------------------------------------------------------------------------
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
    TG_TABLE_NAME || '.' || lower(TG_OP), TG_TABLE_NAME, v_row ->> 'id', 'success', public.change_reason(),
    jsonb_strip_nulls(jsonb_build_object('changed_columns', to_jsonb(v_changed))));
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.audit_row_change() FROM PUBLIC, anon, authenticated;

-- Tables guarded below must be audited (most already are; these make sure).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['retention_policies', 'privacy_rules', 'employees', 'departments', 'profiles', 'dlp_policies', 'user_roles'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM pg_trigger WHERE tgrelid = ('public.' || t)::regclass AND tgname = 'audit_row_change') THEN
      EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
                      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Guards: which changes need a reason
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_change_reason()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_old_days int;
  v_new_days int;
BEGIN
  -- An update that changes nothing is not a change.
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'retention_policies' THEN
    -- Effective period before and after; a missing row means the default.
    v_old_days := CASE WHEN TG_OP = 'INSERT'
                       THEN public.retention_days_for(NEW.company_id, NEW.data_type) ELSE OLD.retention_days END;
    IF TG_OP = 'DELETE' THEN
      v_new_days := (SELECT CASE OLD.data_type
                       WHEN 'events' THEN 180 WHEN 'screenshots' THEN 30 WHEN 'usb_events' THEN 365
                       WHEN 'alerts' THEN 365 WHEN 'sessions' THEN 365 WHEN 'audit_events' THEN 730
                       WHEN 'activity_rollups' THEN 400 END);
    ELSE
      v_new_days := NEW.retention_days;
    END IF;
    IF v_new_days IS NOT NULL AND v_old_days IS NOT NULL AND v_new_days < v_old_days THEN
      PERFORM public.require_change_reason('shorten a retention period');
    END IF;
  ELSIF TG_TABLE_NAME = 'user_roles' THEN
    PERFORM public.require_change_reason('change a role');
  ELSIF TG_TABLE_NAME = 'privacy_rules' THEN
    IF TG_OP = 'DELETE'
       OR (TG_OP = 'UPDATE' AND ((OLD.enabled AND NOT NEW.enabled)
                                 OR NEW.pattern IS DISTINCT FROM OLD.pattern OR NEW.match_type IS DISTINCT FROM OLD.match_type
                                 OR NEW.field IS DISTINCT FROM OLD.field OR NEW.action IS DISTINCT FROM OLD.action)) THEN
      PERFORM public.require_change_reason('weaken or remove a privacy rule');
    END IF;
  ELSIF TG_TABLE_NAME = 'employees' AND TG_OP = 'DELETE' THEN
    PERFORM public.require_change_reason('delete an employee');
  ELSIF TG_TABLE_NAME = 'departments' AND TG_OP = 'DELETE' THEN
    PERFORM public.require_change_reason('delete a department');
  ELSIF TG_TABLE_NAME = 'profiles' THEN
    IF (TG_OP = 'DELETE' AND OLD.status = 'approved')
       OR (TG_OP = 'UPDATE' AND OLD.status = 'approved' AND NEW.status IN ('suspended', 'denied')) THEN
      PERFORM public.require_change_reason('suspend or remove a user');
    END IF;
  ELSIF TG_TABLE_NAME = 'dlp_policies' AND TG_OP = 'UPDATE' THEN
    IF NEW.status = 'retired' AND OLD.status IS DISTINCT FROM 'retired' THEN
      PERFORM public.require_change_reason('retire a DLP policy');
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.guard_change_reason() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('retention_policies', 'INSERT OR UPDATE OR DELETE'),
      ('user_roles', 'INSERT OR UPDATE OR DELETE'),
      ('privacy_rules', 'UPDATE OR DELETE'),
      ('employees', 'DELETE'),
      ('departments', 'DELETE'),
      ('profiles', 'UPDATE OR DELETE'),
      ('dlp_policies', 'UPDATE')) v(tbl, ops) LOOP
    IF to_regclass('public.' || r.tbl) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS guard_change_reason ON public.%I', r.tbl);
      EXECUTE format('CREATE TRIGGER guard_change_reason BEFORE %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.guard_change_reason()', r.ops, r.tbl);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. What a shorter retention period deletes (for the confirmation). Company admins only.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.retention_change_preview(_data_type text, _days integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_current int;
  v_cutoff timestamptz;
  v_rows bigint := 0;
  v_bytes bigint := NULL;
BEGIN
  IF v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF _data_type NOT IN ('events', 'screenshots', 'usb_events', 'alerts', 'sessions', 'audit_events', 'activity_rollups') THEN
    RAISE EXCEPTION 'Unknown data type' USING ERRCODE = '22023';
  END IF;
  IF _days IS NULL OR _days < 1 OR _days > 3650 THEN
    RAISE EXCEPTION 'Days must be 1 to 3650' USING ERRCODE = '22023';
  END IF;
  v_current := public.retention_days_for(v_company, _data_type);
  v_cutoff := now() - make_interval(days => _days);
  IF _days < v_current THEN
    CASE _data_type
      WHEN 'events' THEN SELECT count(*) INTO v_rows FROM public.events WHERE company_id = v_company AND ts < extract(epoch FROM v_cutoff);
      WHEN 'usb_events' THEN SELECT count(*) INTO v_rows FROM public.usb_events WHERE company_id = v_company AND ts < extract(epoch FROM v_cutoff);
      WHEN 'alerts' THEN SELECT count(*) INTO v_rows FROM public.alerts WHERE company_id = v_company AND ts < extract(epoch FROM v_cutoff);
      WHEN 'sessions' THEN SELECT count(*) INTO v_rows FROM public.sessions
                             WHERE company_id = v_company AND status NOT IN ('active', 'idle') AND login_time < v_cutoff;
      WHEN 'audit_events' THEN SELECT count(*) INTO v_rows FROM public.audit_events WHERE company_id = v_company AND occurred_at < v_cutoff;
      WHEN 'activity_rollups' THEN SELECT count(*) INTO v_rows FROM public.activity_hourly WHERE company_id = v_company AND hour < v_cutoff;
      WHEN 'screenshots' THEN
        SELECT count(*), COALESCE(sum((o.metadata ->> 'size')::bigint), 0) INTO v_rows, v_bytes
        FROM public.screenshots s
        LEFT JOIN storage.objects o ON o.bucket_id = 'screenshots' AND o.name = s.image_url
        WHERE s.company_id = v_company AND s.created_at < v_cutoff;
    END CASE;
  END IF;
  RETURN jsonb_build_object('data_type', _data_type, 'current_days', v_current, 'new_days', _days,
    'shorter', _days < v_current, 'rows', v_rows, 'bytes', v_bytes);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.retention_change_preview(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retention_change_preview(text, integer) TO authenticated;
