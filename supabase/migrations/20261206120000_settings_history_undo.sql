-- Settings Phase 4 (rulings in tasks/settings-phase4.md): change history and undo.
-- For a short list of configuration tables (no personal data, no secrets) the row audit trigger now
-- also stores the row key and the before/after values of the changed columns. This is a narrow,
-- deliberate exception to the audit log's "no field values" rule (20261130100100_audit_events.sql).
-- revert_setting_change() undoes one such entry, as the caller, with a required reason.
-- Forward-only, idempotent.

-- ---------------------------------------------------------------------------
-- 1. Which tables can be undone, and their key columns (NULL = not undoable).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.setting_undo_key(_table text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN _table = 'retention_policies' THEN ARRAY['company_id', 'data_type']
    WHEN _table IN ('screenshot_policies', 'work_schedules', 'work_calendar_days', 'activity_categories',
                    'department_category_ratings', 'classification_rules', 'privacy_rules', 'event_rules')
      THEN ARRAY['id']
  END
$$;
REVOKE EXECUTE ON FUNCTION public.setting_undo_key(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.setting_undo_key(text) TO authenticated, service_role;

-- Bookkeeping columns: never part of before/after values (a delete still keeps the whole row).
CREATE OR REPLACE FUNCTION public.setting_undo_skip(_col text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT _col IN ('created_at', 'updated_at', 'created_by', 'updated_by', 'evaluated_until', 'evaluated_day',
                  'last_run_at', 'last_error', 'last_used_at', 'last_seen')
$$;
REVOKE EXECUTE ON FUNCTION public.setting_undo_skip(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.setting_undo_skip(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The row audit trigger (Phase 2 version) plus values for undoable tables.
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
  v_details jsonb;
  v_keycols text[];
  v_values jsonb;
  v_before jsonb;
  v_after jsonb;
  v_revert text;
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
  v_details := jsonb_strip_nulls(jsonb_build_object('changed_columns', to_jsonb(v_changed)));

  -- An undo (revert_setting_change) names the entry it reverts.
  v_revert := NULLIF(current_setting('monisys.revert_of', true), '');
  IF v_revert ~ '^[0-9]{1,18}$' THEN
    v_details := v_details || jsonb_build_object('reverts', v_revert::bigint);
  END IF;

  v_keycols := public.setting_undo_key(TG_TABLE_NAME);
  IF v_keycols IS NOT NULL THEN
    v_values := jsonb_build_object('key', (SELECT jsonb_object_agg(k, v_row -> k) FROM unnest(v_keycols) k));
    IF TG_OP = 'UPDATE' THEN
      SELECT jsonb_object_agg(k, v_old -> k), jsonb_object_agg(k, v_new -> k) INTO v_before, v_after
      FROM unnest(v_changed) k WHERE NOT public.setting_undo_skip(k);
      IF v_before IS NULL THEN
        v_values := NULL;          -- only bookkeeping changed: nothing to undo
      ELSE
        v_values := v_values || jsonb_build_object('before', v_before, 'after', v_after);
      END IF;
    ELSIF TG_OP = 'INSERT' THEN
      SELECT jsonb_object_agg(k, v_new -> k) INTO v_after
      FROM jsonb_object_keys(v_new) k WHERE NOT public.setting_undo_skip(k);
      v_values := v_values || jsonb_build_object('after', COALESCE(v_after, '{}'::jsonb));
    ELSE
      v_values := v_values || jsonb_build_object('row', v_old);
    END IF;
    IF v_values IS NOT NULL THEN
      -- details is limited to 8192 bytes: never fail the change, mark it as not undoable instead.
      IF pg_column_size(v_details || v_values) <= 7900 THEN
        v_details := v_details || v_values;
      ELSE
        v_details := v_details || jsonb_build_object('values_omitted', true);
      END IF;
    END IF;
  END IF;

  PERFORM public._audit_insert(
    v_company, auth.uid(), CASE WHEN auth.uid() IS NULL THEN 'service' ELSE 'user' END,
    TG_TABLE_NAME || '.' || lower(TG_OP), TG_TABLE_NAME, v_row ->> 'id', 'success', public.change_reason(),
    v_details);
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.audit_row_change() FROM PUBLIC, anon, authenticated;

-- Undoable tables must be audited (they are; this makes sure).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['retention_policies', 'screenshot_policies', 'work_schedules', 'work_calendar_days',
                           'activity_categories', 'department_category_ratings', 'classification_rules',
                           'privacy_rules', 'event_rules'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM pg_trigger WHERE tgrelid = ('public.' || t)::regclass AND tgname = 'audit_row_change') THEN
      EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
                      FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Undo one recorded change. Runs as the caller: RLS and the Phase 2 guards apply.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revert_setting_change(p_audit_id bigint, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_reason text := NULLIF(btrim(regexp_replace(COALESCE(p_reason, ''), '[[:cntrl:]]+', ' ', 'g')), '');
  v_company uuid;
  e public.audit_events%ROWTYPE;
  v_table text;
  v_op text;
  v_keycols text[];
  v_cols text[];
  v_where text;
  v_cur jsonb;
  v_vals jsonb;
  v_n int;
  k text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  v_company := public.get_user_company_id(auth.uid());
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF v_reason IS NULL OR length(v_reason) < 5 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'A reason of 5 to 500 characters is required to undo a change'
      USING ERRCODE = '22023', HINT = 'change_reason_required';
  END IF;
  IF p_audit_id IS NULL OR p_audit_id <= 0 THEN
    RAISE EXCEPTION 'Change not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO e FROM public.audit_events WHERE id = p_audit_id;
  IF NOT FOUND OR e.company_id IS DISTINCT FROM v_company THEN
    RAISE EXCEPTION 'Change not found' USING ERRCODE = 'P0002';
  END IF;

  v_table := e.target_type;
  v_op := split_part(e.action, '.', 2);
  v_keycols := public.setting_undo_key(v_table);
  IF v_keycols IS NULL OR e.outcome <> 'success' OR e.action <> v_table || '.' || v_op
     OR v_op NOT IN ('insert', 'update', 'delete') THEN
    RAISE EXCEPTION 'This kind of change cannot be undone here' USING ERRCODE = '22023', HINT = 'revert_unsupported';
  END IF;
  IF NOT (e.details ? 'key') OR e.details ? 'values_omitted'
     OR (v_op = 'update' AND NOT (e.details ? 'before' AND e.details ? 'after'))
     OR (v_op = 'insert' AND NOT (e.details ? 'after'))
     OR (v_op = 'delete' AND NOT (e.details ? 'row')) THEN
    RAISE EXCEPTION 'This change was recorded without its values, so it cannot be undone'
      USING ERRCODE = '22023', HINT = 'revert_unsupported';
  END IF;

  -- Columns that still exist in the table (a dropped column makes an entry not undoable).
  SELECT array_agg(attname::text) INTO v_cols
  FROM pg_attribute WHERE attrelid = ('public.' || v_table)::regclass AND attnum > 0 AND NOT attisdropped;
  v_vals := CASE v_op WHEN 'update' THEN e.details -> 'before' WHEN 'insert' THEN e.details -> 'after' ELSE e.details -> 'row' END;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_vals || (e.details -> 'key')) c WHERE c <> ALL (v_cols)) THEN
    RAISE EXCEPTION 'The table has changed since; this change cannot be undone' USING ERRCODE = '22023', HINT = 'revert_unsupported';
  END IF;

  SELECT string_agg(format('t.%I = r.%I', c, c), ' AND ') INTO v_where FROM unnest(v_keycols) c;

  -- The row as it is now, locked until the end of the transaction.
  EXECUTE format('SELECT to_jsonb(t) FROM public.%1$I t, jsonb_populate_record(NULL::public.%1$I, $1) r
                  WHERE %2$s AND t.company_id = $2 FOR UPDATE OF t', v_table, v_where)
    INTO v_cur USING e.details -> 'key', v_company;

  IF v_op IN ('update', 'insert') THEN
    IF v_cur IS NULL THEN
      RAISE EXCEPTION 'This setting was removed since, so the change cannot be undone'
        USING ERRCODE = 'P0001', HINT = 'revert_conflict';
    END IF;
    FOR k IN SELECT jsonb_object_keys(e.details -> 'after') LOOP
      IF v_cur -> k IS DISTINCT FROM e.details -> 'after' -> k THEN
        RAISE EXCEPTION 'This setting was changed again since. Undo the newer change first.'
          USING ERRCODE = 'P0001', HINT = 'revert_conflict';
      END IF;
    END LOOP;
  ELSIF v_cur IS NOT NULL THEN
    RAISE EXCEPTION 'This setting exists again, so the removal cannot be undone'
      USING ERRCODE = 'P0001', HINT = 'revert_conflict';
  END IF;

  -- The reason and the reverted entry travel to the guards and the audit trigger.
  PERFORM set_config('monisys.change_reason', v_reason, true);
  PERFORM set_config('monisys.revert_of', e.id::text, true);

  IF v_op = 'update' THEN
    EXECUTE format('UPDATE public.%1$I t SET %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1) r
                    WHERE %3$s AND t.company_id = $2', v_table,
                   (SELECT string_agg(format('%I = r.%I', c, c), ', ') FROM jsonb_object_keys(e.details -> 'before') c),
                   v_where)
      USING (e.details -> 'key') || (e.details -> 'before'), v_company;
  ELSIF v_op = 'insert' THEN
    EXECUTE format('DELETE FROM public.%1$I t USING jsonb_populate_record(NULL::public.%1$I, $1) r
                    WHERE %2$s AND t.company_id = $2', v_table, v_where)
      USING e.details -> 'key', v_company;
  ELSE
    IF (e.details -> 'row' ->> 'company_id') IS DISTINCT FROM v_company::text THEN
      RAISE EXCEPTION 'Change not found' USING ERRCODE = 'P0002';
    END IF;
    BEGIN
      EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %3$s FROM jsonb_populate_record(NULL::public.%1$I, $1) r',
                     v_table,
                     (SELECT string_agg(format('%I', c), ', ') FROM jsonb_object_keys(e.details -> 'row') c),
                     (SELECT string_agg(format('r.%I', c), ', ') FROM jsonb_object_keys(e.details -> 'row') c))
        USING e.details -> 'row';
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'This setting exists again, so the removal cannot be undone'
        USING ERRCODE = 'P0001', HINT = 'revert_conflict';
    END;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  PERFORM set_config('monisys.change_reason', '', true);
  PERFORM set_config('monisys.revert_of', '', true);

  IF v_n <> 1 THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';   -- RLS hid the row
  END IF;
  RETURN jsonb_build_object('reverted', e.id, 'table', v_table,
                            'undo', CASE v_op WHEN 'update' THEN 'restored' WHEN 'insert' THEN 'removed' ELSE 'added_back' END);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.revert_setting_change(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revert_setting_change(bigint, text) TO authenticated;
