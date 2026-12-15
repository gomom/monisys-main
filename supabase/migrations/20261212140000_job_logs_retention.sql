-- Phase 5 of tasks/system-status-logs.md:
--   1. import_job_failures(): every minute, copies failed pg_cron runs, activity rollup errors,
--      event rule errors and a stalled rollup watermark into system_logs (sources cron / db).
--      Failures are imported after the fact because a row logged inside a job that then fails is
--      rolled back with it.
--   2. System log retention per company: data types logs_debug / logs_info / logs_warn / logs_error
--      in retention_policies (Evidence & Retention), used by purge_system_logs().
-- Forward-only and safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. Job failure import
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.job_log_import_state (
  id                        smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cron_runid                bigint NOT NULL DEFAULT 0,
  checked_at                timestamptz NOT NULL DEFAULT now(),
  rollup_run_seen           timestamptz,
  rollup_stall_reported_at  timestamptz,
  cron_purged_at            timestamptz
);
ALTER TABLE public.job_log_import_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_log_import_state FROM PUBLIC, anon, authenticated, service_role;

-- pg_cron job name -> log module ("cron.<name>"), within the module pattern of log_write.
CREATE OR REPLACE FUNCTION public._cron_log_module(_jobname text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT 'cron.' || coalesce(nullif(left(regexp_replace(lower(coalesce(_jobname, '')), '[^a-z0-9_.-]+', '-', 'g'), 58), ''), 'unnamed')
$$;
REVOKE EXECUTE ON FUNCTION public._cron_log_module(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.import_job_failures()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_state public.job_log_import_state;
  v_now timestamptz := now();
  v_rows jsonb := '[]'::jsonb;
  v_new_wm bigint;
  v_cron int := 0;
  v_rollup int := 0;
  v_rules int := 0;
  v_stall boolean := false;
  v_rs record;
  v_err text;
  v_result jsonb;
BEGIN
  -- One import at a time; a second caller returns at once.
  IF NOT pg_try_advisory_xact_lock(hashtext('public.import_job_failures')) THEN
    RETURN jsonb_build_object('skipped', 'already running');
  END IF;
  INSERT INTO public.job_log_import_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
  SELECT * INTO v_state FROM public.job_log_import_state WHERE id = 1 FOR UPDATE;

  -- a) Failed pg_cron runs. The watermark stops below the oldest run still in progress, so a long
  --    run that fails after later runs have finished is still imported. Runs "in progress" for
  --    over 6 hours no longer hold it back.
  v_new_wm := v_state.cron_runid;
  IF to_regclass('cron.job_run_details') IS NOT NULL THEN
    EXECUTE $q$
      SELECT coalesce(
        (SELECT min(d.runid) - 1 FROM cron.job_run_details d
          WHERE d.runid > $1 AND d.status IN ('starting', 'running') AND d.start_time > now() - interval '6 hours'),
        (SELECT max(d.runid) FROM cron.job_run_details d),
        $1)$q$
      INTO v_new_wm USING v_state.cron_runid;
    v_new_wm := greatest(v_new_wm, v_state.cron_runid);

    IF v_new_wm > v_state.cron_runid THEN
      EXECUTE $q$
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'occurred_at', coalesce(d.end_time, d.start_time, now()),
                 'severity', 'error', 'source', 'cron',
                 'module', public._cron_log_module(j.jobname),
                 'event', 'cron.run_failed',
                 'message', 'Scheduled job failed: ' || coalesce(nullif(left(btrim(d.return_message, E' \t\r\n'), 1500), ''), 'no error message'),
                 'context', jsonb_build_object('job', j.jobname, 'jobid', d.jobid, 'runid', d.runid,
                   'command', left(d.command, 200),
                   'duration_ms', CASE WHEN d.end_time IS NOT NULL AND d.start_time IS NOT NULL
                                       THEN round(extract(epoch FROM d.end_time - d.start_time) * 1000) END))
               ORDER BY d.runid), '[]'::jsonb)
        FROM (SELECT * FROM cron.job_run_details d
               WHERE d.runid > $1 AND d.runid <= $2 AND d.status = 'failed'
                 AND coalesce(d.end_time, d.start_time, now()) > now() - interval '29 days'
               ORDER BY d.runid LIMIT 200) d
        LEFT JOIN cron.job j ON j.jobid = d.jobid$q$
        INTO v_result USING v_state.cron_runid, v_new_wm;
      v_cron := jsonb_array_length(v_result);
      v_rows := v_rows || v_result;
      -- At most 200 a minute: when more failed, continue after the last one imported.
      IF v_cron = 200 THEN
        v_new_wm := (v_result -> 199 -> 'context' ->> 'runid')::bigint;
      END IF;
    END IF;

    -- pg_cron keeps every run forever; drop run details older than 14 days once a day.
    IF v_state.cron_purged_at IS NULL OR v_state.cron_purged_at < v_now - interval '1 day' THEN
      EXECUTE $q$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '14 days'$q$;
      v_state.cron_purged_at := v_now;
    END IF;
  END IF;

  -- b) Activity rollup: errors of a run not seen before; a watermark more than 15 minutes behind
  --    (reported at most once an hour).
  IF to_regclass('public.activity_rollup_state') IS NOT NULL THEN
    SELECT s.watermark, s.last_run_at, s.last_result INTO v_rs FROM public.activity_rollup_state s WHERE s.id = 1;
    IF FOUND THEN
      IF v_rs.last_run_at IS NOT NULL AND v_rs.last_run_at IS DISTINCT FROM v_state.rollup_run_seen THEN
        IF jsonb_typeof(v_rs.last_result -> 'errors') = 'array' THEN
          FOR v_err IN SELECT e FROM jsonb_array_elements_text(v_rs.last_result -> 'errors') e LIMIT 20 LOOP
            v_rows := v_rows || jsonb_build_array(jsonb_build_object(
              'occurred_at', v_rs.last_run_at, 'severity', 'error', 'source', 'db', 'module', 'db.rollups',
              'event', 'rollups.device_failed', 'message', 'Activity rollup failed: ' || left(v_err, 1500),
              'company_id', CASE WHEN v_err ~* c_uuid THEN substr(v_err, 1, 36) END));
            v_rollup := v_rollup + 1;
          END LOOP;
        END IF;
        v_state.rollup_run_seen := v_rs.last_run_at;
      END IF;
      IF v_rs.watermark IS NOT NULL AND v_rs.watermark < v_now - interval '15 minutes'
         AND (v_state.rollup_stall_reported_at IS NULL OR v_state.rollup_stall_reported_at < v_now - interval '1 hour') THEN
        v_rows := v_rows || jsonb_build_array(jsonb_build_object(
          'severity', 'warn', 'source', 'db', 'module', 'db.rollups', 'event', 'rollups.stalled',
          'message', 'Activity rollups are behind: reports and dashboards miss recent activity',
          'context', jsonb_build_object('watermark', v_rs.watermark, 'last_run_at', v_rs.last_run_at,
                                        'lag_minutes', round(extract(epoch FROM v_now - v_rs.watermark) / 60))));
        v_state.rollup_stall_reported_at := v_now;
        v_stall := true;
      END IF;
    END IF;
  END IF;

  -- c) Event rules that failed since the last check (the evaluator keeps going and stores last_error).
  IF to_regclass('public.event_rules') IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'occurred_at', r.last_run_at, 'severity', 'error', 'source', 'db', 'module', 'db.rules',
             'event', 'rules.rule_failed', 'company_id', r.company_id,
             'message', 'Event rule failed: ' || left(r.last_error, 1000),
             'context', jsonb_build_object('rule_id', r.id, 'rule', left(r.name, 120), 'type', r.type))), '[]'::jsonb),
           count(*)
      INTO v_result, v_rules
      FROM (SELECT * FROM public.event_rules r
             WHERE r.last_error IS NOT NULL AND r.last_run_at > v_state.checked_at AND r.last_run_at <= v_now
             ORDER BY r.last_run_at LIMIT 100) r;
    v_rows := v_rows || v_result;
  END IF;

  v_result := CASE WHEN jsonb_array_length(v_rows) > 0 THEN public.log_write(v_rows) END;

  UPDATE public.job_log_import_state
     SET cron_runid = v_new_wm, checked_at = v_now, rollup_run_seen = v_state.rollup_run_seen,
         rollup_stall_reported_at = v_state.rollup_stall_reported_at, cron_purged_at = v_state.cron_purged_at
   WHERE id = 1;

  RETURN jsonb_build_object('cron_failures', v_cron, 'rollup_errors', v_rollup, 'rule_errors', v_rules,
                            'rollup_stalled', v_stall, 'cron_runid', v_new_wm, 'write', v_result);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.import_job_failures() FROM PUBLIC, anon, authenticated, service_role;

-- Start after the current history: failures from before this migration are not imported.
DO $$
DECLARE v_max bigint := 0;
BEGIN
  IF to_regclass('cron.job_run_details') IS NOT NULL THEN
    EXECUTE 'SELECT coalesce(max(runid), 0) FROM cron.job_run_details' INTO v_max;
  END IF;
  INSERT INTO public.job_log_import_state (id, cron_runid, rollup_run_seen)
  VALUES (1, v_max, (SELECT s.last_run_at FROM public.activity_rollup_state s WHERE s.id = 1))
  ON CONFLICT (id) DO NOTHING;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'job-failures-import';
    PERFORM cron.schedule('job-failures-import', '* * * * *', 'SELECT public.import_job_failures()');
  ELSE
    RAISE WARNING 'pg_cron is not installed: schedule SELECT public.import_job_failures() every minute another way';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. System log retention per company
-- ---------------------------------------------------------------------------
-- Defaults per data type, in one place (retention_days_for, the change guard and the preview use it).
CREATE OR REPLACE FUNCTION public.retention_default_days(_data_type text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE _data_type
    WHEN 'events' THEN 180 WHEN 'screenshots' THEN 30 WHEN 'usb_events' THEN 365
    WHEN 'alerts' THEN 365 WHEN 'sessions' THEN 365 WHEN 'audit_events' THEN 730
    WHEN 'activity_rollups' THEN 400
    WHEN 'logs_debug' THEN 3 WHEN 'logs_info' THEN 14 WHEN 'logs_warn' THEN 30 WHEN 'logs_error' THEN 90
  END
$$;
REVOKE EXECUTE ON FUNCTION public.retention_default_days(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retention_default_days(text) TO authenticated, service_role;

-- Allowed range per data type: system logs live at most 90 days (daily partitions are dropped
-- then); errors stay at least 7 days, like the manual delete rule.
CREATE OR REPLACE FUNCTION public.retention_bounds(_data_type text, OUT min_days integer, OUT max_days integer)
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE _data_type WHEN 'audit_events' THEN 365 WHEN 'logs_error' THEN 7 ELSE 1 END,
         CASE _data_type WHEN 'logs_debug' THEN 30 WHEN 'logs_info' THEN 90 WHEN 'logs_warn' THEN 90
                         WHEN 'logs_error' THEN 90 ELSE 3650 END
$$;
REVOKE EXECUTE ON FUNCTION public.retention_bounds(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retention_bounds(text) TO authenticated, service_role;

ALTER TABLE public.retention_policies DROP CONSTRAINT IF EXISTS retention_policies_data_type_check;
ALTER TABLE public.retention_policies ADD CONSTRAINT retention_policies_data_type_check
  CHECK (data_type IN ('events', 'screenshots', 'usb_events', 'alerts', 'sessions', 'audit_events', 'activity_rollups',
                       'logs_debug', 'logs_info', 'logs_warn', 'logs_error'));
ALTER TABLE public.retention_policies DROP CONSTRAINT IF EXISTS retention_policies_logs_bounds;
ALTER TABLE public.retention_policies ADD CONSTRAINT retention_policies_logs_bounds
  CHECK (data_type NOT IN ('logs_debug', 'logs_info', 'logs_warn', 'logs_error')
         OR retention_days BETWEEN (public.retention_bounds(data_type)).min_days AND (public.retention_bounds(data_type)).max_days);

CREATE OR REPLACE FUNCTION public.retention_days_for(_company uuid, _data_type text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT r.retention_days FROM public.retention_policies r WHERE r.company_id = _company AND r.data_type = _data_type),
    public.retention_default_days(_data_type))
$$;

-- Change guard: unchanged except that a removed row falls back to retention_default_days().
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
      v_new_days := public.retention_default_days(OLD.data_type);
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
  v_min int;
  v_max int;
BEGIN
  IF v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF public.retention_default_days(_data_type) IS NULL THEN
    RAISE EXCEPTION 'Unknown data type' USING ERRCODE = '22023';
  END IF;
  SELECT b.min_days, b.max_days INTO v_min, v_max FROM public.retention_bounds(_data_type) b;
  IF _days IS NULL OR _days < v_min OR _days > v_max THEN
    RAISE EXCEPTION 'Days must be % to %', v_min, v_max USING ERRCODE = '22023';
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
      ELSE
        SELECT count(*) INTO v_rows FROM public.system_logs s
        WHERE s.company_id = v_company AND s.occurred_at < v_cutoff
          AND s.severity = ANY (CASE _data_type WHEN 'logs_debug' THEN ARRAY[10] WHEN 'logs_info' THEN ARRAY[20]
                                                WHEN 'logs_warn' THEN ARRAY[30] ELSE ARRAY[40, 50] END::smallint[]);
    END CASE;
  END IF;
  RETURN jsonb_build_object('data_type', _data_type, 'current_days', v_current, 'new_days', _days,
    'shorter', _days < v_current, 'rows', v_rows, 'bytes', v_bytes, 'min_days', v_min, 'max_days', v_max);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.retention_change_preview(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retention_change_preview(text, integer) TO authenticated;

-- Debug / info / warn / error rows past their company's period (or the default; rows without a
-- company use the defaults). Errors kept the default 90 days are left to the partition drop.
CREATE OR REPLACE FUNCTION public.purge_system_logs(_batch integer DEFAULT 50000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_left int := least(greatest(coalesce(_batch, 50000), 1), 500000);
  v_n int;
  v_total int := 0;
  v_rule record;
  v_min int;
BEGIN
  FOR v_rule IN SELECT * FROM (VALUES ('logs_debug', ARRAY[10]::smallint[]), ('logs_info', ARRAY[20]::smallint[]),
                                      ('logs_warn', ARRAY[30]::smallint[]), ('logs_error', ARRAY[40, 50]::smallint[]))
                             AS t(data_type, sevs) LOOP
    EXIT WHEN v_left <= 0;
    -- The shortest period any company uses bounds the scan by time.
    v_min := least(public.retention_default_days(v_rule.data_type),
                   (SELECT min(r.retention_days) FROM public.retention_policies r WHERE r.data_type = v_rule.data_type));
    CONTINUE WHEN v_min >= 90;
    WITH victims AS (
      SELECT s.occurred_at, s.id FROM public.system_logs s
      LEFT JOIN public.retention_policies r ON r.company_id = s.company_id AND r.data_type = v_rule.data_type
      WHERE s.severity = ANY (v_rule.sevs)
        AND s.occurred_at < now() - make_interval(days => v_min)
        AND s.occurred_at < now() - make_interval(days => coalesce(r.retention_days, public.retention_default_days(v_rule.data_type)))
      LIMIT v_left)
    DELETE FROM public.system_logs s USING victims v
    WHERE s.occurred_at = v.occurred_at AND s.id = v.id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
    v_left := v_left - v_n;
  END LOOP;
  RETURN v_total;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.purge_system_logs(integer) FROM PUBLIC, anon, authenticated, service_role;
