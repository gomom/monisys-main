-- System Status → Log System, phase 1 (tasks/system-status-logs.md, sections 2.2, 2.3 and 2.7).
-- Operational logs (debug … critical) from edge functions and the database; agents and the web
-- app follow in phases 2 and 4. Kept apart from audit_events on purpose: audit_events is the
-- append-only, hash-chained record of who did what, and debug volume does not belong there.
--
-- Access: no role can touch the table or its partitions directly. Writes go through log_write()
-- (service_role only). Reads come in phase 3 through SECURITY DEFINER functions; the RLS policy
-- below is defence in depth for them.
-- Partitions live in the log_partitions schema, which PostgREST does not expose and no API role can
-- use: a partition read by name would otherwise skip the parent's RLS policy.
--
-- Forward-only, safe to re-run.

CREATE SCHEMA IF NOT EXISTS log_partitions;
REVOKE ALL ON SCHEMA log_partitions FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.system_logs (
  id             bigint GENERATED ALWAYS AS IDENTITY,
  occurred_at    timestamptz NOT NULL,                 -- the source's clock
  received_at    timestamptz NOT NULL DEFAULT now(),   -- the server's clock (to spot clock skew)
  company_id     uuid,                                 -- NULL = platform-wide; no FK, logs outlive a company
  severity       smallint NOT NULL CHECK (severity IN (10, 20, 30, 40, 50)), -- debug info warn error critical
  source         text NOT NULL CHECK (source IN ('agent', 'edge', 'db', 'web', 'cron', 'infra')),
  module         text NOT NULL CHECK (module ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  event          text CHECK (event IS NULL OR event ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$'),
  message        text NOT NULL CHECK (length(message) BETWEEN 1 AND 2000),
  stack          text CHECK (stack IS NULL OR length(stack) <= 16000),
  correlation_id uuid,
  device_id      text CHECK (device_id IS NULL OR length(device_id) BETWEEN 1 AND 128),
  agent_version  text CHECK (agent_version IS NULL OR length(agent_version) BETWEEN 1 AND 64),
  actor_id       uuid,
  context        jsonb NOT NULL DEFAULT '{}'::jsonb
                 CHECK (jsonb_typeof(context) = 'object' AND octet_length(context::text) <= 8192),
  fingerprint    text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{32}$'),
  repeat_count   integer NOT NULL DEFAULT 1 CHECK (repeat_count >= 1),
  search         tsvector GENERATED ALWAYS AS
                 (to_tsvector('simple', module || ' ' || coalesce(event, '') || ' ' || message)) STORED,
  PRIMARY KEY (occurred_at, id)
) PARTITION BY RANGE (occurred_at);

REVOKE ALL ON public.system_logs FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.system_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins and auditors read own company logs" ON public.system_logs;
CREATE POLICY "Admins and auditors read own company logs" ON public.system_logs
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin()
    OR (company_id = public.get_user_company_id(auth.uid())
        AND public.has_any_role(ARRAY['admin', 'auditor']::public.app_role[]))
  );

-- Indexes on the parent; every partition gets them.
CREATE INDEX IF NOT EXISTS system_logs_company_time_idx
  ON public.system_logs (company_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS system_logs_company_problems_idx
  ON public.system_logs (company_id, severity, occurred_at DESC) WHERE severity >= 30;
CREATE INDEX IF NOT EXISTS system_logs_correlation_idx
  ON public.system_logs (correlation_id) WHERE correlation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS system_logs_company_device_idx
  ON public.system_logs (company_id, device_id, occurred_at DESC) WHERE device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS system_logs_company_module_idx
  ON public.system_logs (company_id, module, occurred_at DESC);
CREATE INDEX IF NOT EXISTS system_logs_search_idx
  ON public.system_logs USING gin (search);
-- log_write() looks up the row to merge a repeat into.
CREATE INDEX IF NOT EXISTS system_logs_fingerprint_idx
  ON public.system_logs (fingerprint, occurred_at DESC);
-- purge_system_logs() deletes debug, info and warn rows by age.
CREATE INDEX IF NOT EXISTS system_logs_purge_idx
  ON public.system_logs (severity, occurred_at) WHERE severity <= 30;

-- Catches rows outside every daily partition (only if maintenance stopped for over a week).
-- system_logs_maintain() warns while it holds rows.
CREATE TABLE IF NOT EXISTS log_partitions.system_logs_default PARTITION OF public.system_logs DEFAULT;
REVOKE ALL ON log_partitions.system_logs_default FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE log_partitions.system_logs_default ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- Redaction. Mirrors supabase/functions/_shared/redact.ts; both are tested against
-- supabase/functions/_shared/redact-vectors.json. Writers redact first; this is the last line.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_redact(_s text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    _s,
    'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', '[jwt]', 'g'),
    '(bearer\s+)[A-Za-z0-9._~+/=-]+', '\1[redacted]', 'gi'),
    '(x-api-key["'']?\s*[:=]\s*["'']?)[^\s"'',;]+', '\1[redacted]', 'gi'),
    'msk_[A-Za-z0-9_-]{8,}', 'msk_[redacted]', 'g'),
    '((password|passwd|pwd|secret|token|api[_-]?key)["'']?\s*[:=]\s*["'']?)[^\s"''&,;]+', '\1[redacted]', 'gi'),
    '(https?://[^\s?#"'']+)\?[^\s#"'']*', '\1?[redacted]', 'gi'),
    '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]', 'g')
$$;
REVOKE EXECUTE ON FUNCTION public.log_redact(text) FROM PUBLIC, anon, authenticated;

-- Same message, different numbers or ids => same fingerprint (used to merge repeats and, in
-- phase 3, to group them).
CREATE OR REPLACE FUNCTION public.log_fingerprint(_source text, _module text, _event text, _message text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT md5(_source || '|' || _module || '|' || coalesce(_event, '') || '|' ||
    left(regexp_replace(regexp_replace(regexp_replace(regexp_replace(lower(_message),
      '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '<uuid>', 'g'),
      '\m[0-9a-f]{8,}\M', '<hex>', 'g'),
      '[0-9]+', '#', 'g'),
      '\s+', ' ', 'g'), 500))
$$;
REVOKE EXECUTE ON FUNCTION public.log_fingerprint(text, text, text, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- log_write(rows): the only way in. service_role only (edge functions) and plpgsql jobs.
-- rows: JSON array (≤ 500) of objects:
--   occurred_at (ISO text or Unix seconds; default now), severity (10–50 or debug|info|warn|
--   warning|error|critical|fatal), source, module, message (required), event, stack,
--   correlation_id, company_id, device_id, agent_version, actor_id, context (object), repeat (≥ 1)
-- A bad row is rejected and counted (first 5 reasons returned); only a malformed batch raises.
-- A row repeating one with the same company, device and fingerprint less than 60 s earlier is
-- merged into it (repeat_count). Rows are merged in lock-key order, so concurrent writers serialise
-- per fingerprint without deadlocking.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_write(_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r jsonb;
  v_valid jsonb := '[]'::jsonb;
  v_inserted int := 0;
  v_merged int := 0;
  v_rejected int := 0;
  v_errors text[] := '{}';
  v_occ timestamptz;
  v_sev smallint;
  v_source text;
  v_module text;
  v_event text;
  v_message text;
  v_stack text;
  v_ctx jsonb;
  v_repeat int;
  v_company uuid;
  v_device text;
  v_fp text;
  v_target record;
BEGIN
  IF _rows IS NULL OR jsonb_typeof(_rows) <> 'array' THEN
    RAISE EXCEPTION 'log_write: rows must be a JSON array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(_rows) > 500 THEN
    RAISE EXCEPTION 'log_write: at most 500 rows per call' USING ERRCODE = '22023';
  END IF;

  -- Pass 1: validate and normalise each row on its own.
  FOR r IN SELECT value FROM jsonb_array_elements(_rows) LOOP
    BEGIN
      IF jsonb_typeof(r) <> 'object' THEN
        RAISE EXCEPTION 'row is not an object';
      END IF;

      v_occ := CASE jsonb_typeof(r->'occurred_at')
        WHEN 'number' THEN to_timestamp((r->>'occurred_at')::double precision)
        WHEN 'string' THEN (r->>'occurred_at')::timestamptz
        WHEN 'null' THEN now()
        ELSE CASE WHEN r ? 'occurred_at' THEN NULL ELSE now() END
      END;
      IF v_occ IS NULL OR v_occ > now() + interval '24 hours' OR v_occ < now() - interval '30 days' THEN
        RAISE EXCEPTION 'occurred_at missing or outside now - 30 days … now + 24 hours';
      END IF;

      v_sev := CASE
        WHEN jsonb_typeof(r->'severity') = 'number' THEN (r->>'severity')::smallint
        ELSE CASE lower(r->>'severity')
          WHEN 'debug' THEN 10 WHEN 'info' THEN 20 WHEN 'warn' THEN 30 WHEN 'warning' THEN 30
          WHEN 'error' THEN 40 WHEN 'critical' THEN 50 WHEN 'fatal' THEN 50 END
      END;
      IF v_sev IS NULL OR v_sev NOT IN (10, 20, 30, 40, 50) THEN
        RAISE EXCEPTION 'severity must be 10, 20, 30, 40, 50 or a level name';
      END IF;

      v_source := r->>'source';
      IF v_source IS NULL OR v_source NOT IN ('agent', 'edge', 'db', 'web', 'cron', 'infra') THEN
        RAISE EXCEPTION 'source is invalid';
      END IF;
      v_module := r->>'module';
      IF v_module IS NULL OR v_module !~ '^[a-z][a-z0-9_.-]{0,63}$' THEN
        RAISE EXCEPTION 'module is invalid';
      END IF;
      v_event := nullif(r->>'event', '');
      IF v_event IS NOT NULL AND v_event !~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$' THEN
        RAISE EXCEPTION 'event is invalid';
      END IF;

      v_message := left(btrim(public.log_redact(coalesce(r->>'message', ''))), 2000);
      IF v_message = '' THEN
        RAISE EXCEPTION 'message is required';
      END IF;
      v_stack := left(public.log_redact(nullif(r->>'stack', '')), 16000);

      v_ctx := coalesce(r->'context', '{}'::jsonb);
      IF jsonb_typeof(v_ctx) <> 'object' THEN
        v_ctx := '{}'::jsonb;
      END IF;
      BEGIN
        v_ctx := public.log_redact(v_ctx::text)::jsonb;
      EXCEPTION WHEN others THEN
        v_ctx := '{"_redaction_failed": true}'::jsonb;
      END;
      IF octet_length(v_ctx::text) > 8000 THEN
        v_ctx := '{"_truncated": true}'::jsonb;
      END IF;

      v_repeat := CASE WHEN jsonb_typeof(r->'repeat') = 'number'
                       THEN least(greatest((r->>'repeat')::numeric, 1), 1000000)::int ELSE 1 END;
      v_company := CASE WHEN r->>'company_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        THEN (r->>'company_id')::uuid END;
      IF v_company IS NULL AND nullif(r->>'company_id', '') IS NOT NULL THEN
        RAISE EXCEPTION 'company_id must be a UUID';
      END IF;
      v_device := left(nullif(btrim(r->>'device_id'), ''), 128);
      v_fp := public.log_fingerprint(v_source, v_module, v_event, v_message);

      v_valid := v_valid || jsonb_build_array(jsonb_build_object(
        'occurred_at', v_occ, 'severity', v_sev, 'source', v_source, 'module', v_module,
        'event', v_event, 'message', v_message, 'stack', v_stack, 'context', v_ctx,
        'repeat', v_repeat, 'company_id', v_company, 'device_id', v_device, 'fingerprint', v_fp,
        'correlation_id', CASE WHEN r->>'correlation_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                               THEN r->>'correlation_id' END,
        'actor_id', CASE WHEN r->>'actor_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                         THEN r->>'actor_id' END,
        'agent_version', left(nullif(btrim(r->>'agent_version'), ''), 64),
        'lock', hashtextextended(coalesce(v_company::text, '') || '|' || v_fp || '|' || coalesce(v_device, ''), 0)));
    EXCEPTION WHEN others THEN
      v_rejected := v_rejected + 1;
      IF cardinality(v_errors) < 5 THEN
        v_errors := v_errors || SQLERRM;
      END IF;
    END;
  END LOOP;

  -- Pass 2: merge or insert, one lock per (company, fingerprint, device), taken in key order.
  FOR r IN SELECT value FROM jsonb_array_elements(v_valid) ORDER BY (value->>'lock')::bigint LOOP
    BEGIN
      PERFORM pg_advisory_xact_lock((r->>'lock')::bigint);
      v_occ := (r->>'occurred_at')::timestamptz;
      v_company := (r->>'company_id')::uuid;
      v_device := r->>'device_id';

      SELECT s.occurred_at, s.id INTO v_target
      FROM public.system_logs s
      WHERE s.fingerprint = r->>'fingerprint'
        AND s.company_id IS NOT DISTINCT FROM v_company
        AND s.device_id IS NOT DISTINCT FROM v_device
        AND s.occurred_at BETWEEN v_occ - interval '60 seconds' AND v_occ
      ORDER BY s.occurred_at DESC
      LIMIT 1;

      IF FOUND THEN
        UPDATE public.system_logs s
        SET repeat_count = s.repeat_count + (r->>'repeat')::int,
            context = CASE WHEN octet_length(s.context::text) < 8100
                           THEN s.context || jsonb_build_object('last_at', v_occ) ELSE s.context END
        WHERE s.occurred_at = v_target.occurred_at AND s.id = v_target.id;
        v_merged := v_merged + 1;
      ELSE
        INSERT INTO public.system_logs (occurred_at, company_id, severity, source, module, event, message,
          stack, correlation_id, device_id, agent_version, actor_id, context, fingerprint, repeat_count)
        VALUES (v_occ, v_company, (r->>'severity')::smallint, r->>'source', r->>'module', r->>'event',
          r->>'message', r->>'stack', (r->>'correlation_id')::uuid, v_device, r->>'agent_version',
          (r->>'actor_id')::uuid, r->'context', r->>'fingerprint', (r->>'repeat')::int);
        v_inserted := v_inserted + 1;
      END IF;
    EXCEPTION WHEN others THEN
      v_rejected := v_rejected + 1;
      IF cardinality(v_errors) < 5 THEN
        v_errors := v_errors || SQLERRM;
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object('inserted', v_inserted, 'merged', v_merged, 'rejected', v_rejected,
                            'errors', to_jsonb(v_errors));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.log_write(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_write(jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- Daily partitions (UTC days): keep today - 30 … today + 7 in place, so every row log_write
-- accepts has one, and drop days older than 90. Creating a day fails if the default partition
-- already holds rows for it; that day is skipped and reported instead of failing the whole run.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.system_logs_maintain()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_day date;
  v_name text;
  v_created int := 0;
  v_dropped int := 0;
  v_failed text[] := '{}';
  v_default_rows bigint;
  v_part record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('system_logs_maintain', 0));

  FOR v_day IN SELECT generate_series(v_today - 30, v_today + 7, interval '1 day')::date LOOP
    v_name := 'system_logs_p' || to_char(v_day, 'YYYYMMDD');
    CONTINUE WHEN to_regclass('log_partitions.' || v_name) IS NOT NULL;
    BEGIN
      EXECUTE format(
        'CREATE TABLE log_partitions.%I PARTITION OF public.system_logs FOR VALUES FROM (%L) TO (%L)',
        v_name, v_day::text || ' 00:00:00+00', (v_day + 1)::text || ' 00:00:00+00');
      EXECUTE format('REVOKE ALL ON log_partitions.%I FROM PUBLIC, anon, authenticated, service_role', v_name);
      EXECUTE format('ALTER TABLE log_partitions.%I ENABLE ROW LEVEL SECURITY', v_name);
      v_created := v_created + 1;
    EXCEPTION WHEN others THEN
      v_failed := v_failed || (v_name || ': ' || SQLERRM);
    END;
  END LOOP;

  FOR v_part IN
    SELECT c.relname
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE i.inhparent = 'public.system_logs'::regclass
      AND n.nspname = 'log_partitions'
      AND c.relname ~ '^system_logs_p[0-9]{8}$'
      AND to_date(substr(c.relname, 14), 'YYYYMMDD') < v_today - 90
  LOOP
    EXECUTE format('DROP TABLE log_partitions.%I', v_part.relname);
    v_dropped := v_dropped + 1;
  END LOOP;

  SELECT count(*) INTO v_default_rows FROM log_partitions.system_logs_default;

  IF cardinality(v_failed) > 0 OR v_default_rows > 0 THEN
    PERFORM public.log_write(jsonb_build_array(jsonb_build_object(
      'severity', 'warn', 'source', 'db', 'module', 'db.logs', 'event', 'logs.partition_problem',
      'message', 'Log partition maintenance needs attention',
      'context', jsonb_build_object('failed', to_jsonb(v_failed), 'default_rows', v_default_rows))));
  END IF;

  RETURN jsonb_build_object('created', v_created, 'dropped', v_dropped,
                            'failed', to_jsonb(v_failed), 'default_rows', v_default_rows);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.system_logs_maintain() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Retention by severity: debug 3 days, info 14, warn 30. Errors and criticals stay until their
-- partition is dropped at 90 days. Batched; returns the number of rows deleted.
-- ---------------------------------------------------------------------------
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
BEGIN
  FOR v_rule IN SELECT * FROM (VALUES (10::smallint, interval '3 days'), (20::smallint, interval '14 days'),
                                      (30::smallint, interval '30 days')) AS t(sev, keep) LOOP
    EXIT WHEN v_left <= 0;
    WITH victims AS (
      SELECT s.occurred_at, s.id FROM public.system_logs s
      WHERE s.severity = v_rule.sev AND s.occurred_at < now() - v_rule.keep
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

SELECT public.system_logs_maintain();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('system-logs-maintain', '5 */6 * * *', 'SELECT public.system_logs_maintain()');
    PERFORM cron.schedule('system-logs-retention', '41 * * * *', 'SELECT public.purge_system_logs(50000)');
  END IF;
END $$;
