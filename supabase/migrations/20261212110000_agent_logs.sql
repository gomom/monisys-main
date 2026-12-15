-- System Status → Log System, phase 2 (tasks/system-status-logs.md, sections 2.2–2.4 and 2.7).
-- Agents send their own log rows with each batch (agent-ingest writes them through
-- log_write_agent), report their health in each heartbeat (device_health), and an admin can turn
-- a device's log level up for a limited time (set_device_log_level).
-- Forward-only, safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. Redaction: home folders in paths and tracebacks name the user ("C:\Users\jdoe\…"), and the
--    email rule is bounded to RFC lengths (unbounded, it is quadratic on long stack traces).
--    Same rules, same order as _shared/redact.ts and monisys_agent/redact.py.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_redact(_s text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public
AS $$
  SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    _s,
    'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+', '[jwt]', 'g'),
    '(bearer\s+)[A-Za-z0-9._~+/=-]+', '\1[redacted]', 'gi'),
    '(x-api-key["'']?\s*[:=]\s*["'']?)[^\s"'',;]+', '\1[redacted]', 'gi'),
    'msk_[A-Za-z0-9_-]{8,}', 'msk_[redacted]', 'g'),
    '((password|passwd|pwd|secret|token|api[_-]?key)["'']?\s*[:=]\s*["'']?)[^\s"''&,;]+', '\1[redacted]', 'gi'),
    '(https?://[^\s?#"'']+)\?[^\s#"'']*', '\1?[redacted]', 'gi'),
    '[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}', '[email]', 'g'),
    '([A-Za-z]:\\{1,2}Users\\{1,2}|/Users/|/home/)[^\\/\s"'']+', '\1[user]', 'gi')
$$;
REVOKE EXECUTE ON FUNCTION public.log_redact(text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Agent health: the latest heartbeat's self-metrics per device (agent-ingest upserts it), so the
--    Agents view never scans events.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_health (
  company_id       uuid NOT NULL,
  device_id        text NOT NULL,
  reported_at      timestamptz NOT NULL,              -- heartbeat time, agent clock
  updated_at       timestamptz NOT NULL DEFAULT now(),
  agent_version    text CHECK (agent_version IS NULL OR length(agent_version) <= 64),
  rss_mb           real,
  cpu_pct          real,
  threads          integer,
  handles          integer,
  loop_max_ms      integer,
  loop_p95_ms      integer,
  queue_events     integer,
  spool_bytes      bigint,
  dropped_events   bigint,
  send_fail_streak integer,
  last_http_status integer,
  clock_jump_s     integer,
  auth_refused     integer,
  metrics          jsonb NOT NULL DEFAULT '{}'::jsonb
                   CHECK (jsonb_typeof(metrics) = 'object' AND octet_length(metrics::text) <= 8192),
  PRIMARY KEY (company_id, device_id),
  FOREIGN KEY (company_id, device_id) REFERENCES public.devices (company_id, device_id) ON DELETE CASCADE
);
REVOKE ALL ON public.device_health FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.device_health TO service_role;
ALTER TABLE public.device_health ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins and auditors read own company device health" ON public.device_health;
CREATE POLICY "Admins and auditors read own company device health" ON public.device_health
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin()
    OR (company_id = public.get_user_company_id(auth.uid())
        AND public.has_any_role(ARRAY['admin', 'auditor']::public.app_role[]))
  );

-- ---------------------------------------------------------------------------
-- 3. Per-device log level, temporary. Its own table (not devices) because managers may update
--    devices directly; this one changes only through set_device_log_level, which is audited.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_log_levels (
  company_id uuid NOT NULL,
  device_id  text NOT NULL,
  level      text NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
  until      timestamptz NOT NULL,
  set_by     uuid,
  set_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, device_id),
  FOREIGN KEY (company_id, device_id) REFERENCES public.devices (company_id, device_id) ON DELETE CASCADE
);
REVOKE ALL ON public.device_log_levels FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.device_log_levels TO service_role;
ALTER TABLE public.device_log_levels ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins and auditors read own company log levels" ON public.device_log_levels;
CREATE POLICY "Admins and auditors read own company log levels" ON public.device_log_levels
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin()
    OR (company_id = public.get_user_company_id(auth.uid())
        AND public.has_any_role(ARRAY['admin', 'auditor']::public.app_role[]))
  );

-- _level: debug | info | warn | error, or NULL / 'default' to go back to the agent's default (warn).
-- _minutes: 15–1440. Company admins, own company's devices only. Returns {level, until}.
CREATE OR REPLACE FUNCTION public.set_device_log_level(_device_id text, _level text, _minutes integer DEFAULT 60)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_level text := nullif(lower(btrim(coalesce(_level, ''))), 'default');
  v_until timestamptz;
BEGIN
  IF auth.uid() IS NULL OR v_company IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'only company admins can change a device''s log level' USING ERRCODE = '42501';
  END IF;
  IF _device_id IS NULL OR length(_device_id) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'device_id is invalid' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.devices WHERE company_id = v_company AND device_id = _device_id) THEN
    RAISE EXCEPTION 'device not found' USING ERRCODE = 'P0002';
  END IF;
  v_level := nullif(v_level, '');

  IF v_level IS NULL THEN
    DELETE FROM public.device_log_levels WHERE company_id = v_company AND device_id = _device_id;
  ELSE
    IF v_level NOT IN ('debug', 'info', 'warn', 'error') THEN
      RAISE EXCEPTION 'level must be debug, info, warn, error or default' USING ERRCODE = '22023';
    END IF;
    IF _minutes IS NULL OR _minutes NOT BETWEEN 15 AND 1440 THEN
      RAISE EXCEPTION 'minutes must be between 15 and 1440' USING ERRCODE = '22023';
    END IF;
    v_until := now() + make_interval(mins => _minutes);
    INSERT INTO public.device_log_levels (company_id, device_id, level, until, set_by, set_at)
    VALUES (v_company, _device_id, v_level, v_until, auth.uid(), now())
    ON CONFLICT (company_id, device_id)
    DO UPDATE SET level = EXCLUDED.level, until = EXCLUDED.until, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;
  END IF;

  PERFORM public._audit_insert(v_company, auth.uid(), 'user', 'device.log_level_set', 'device', _device_id,
    'success', NULL, jsonb_build_object('level', coalesce(v_level, 'default'), 'minutes', _minutes, 'until', v_until));
  RETURN jsonb_build_object('level', coalesce(v_level, 'default'), 'until', v_until);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.set_device_log_level(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_device_log_level(text, text, integer) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Agent log rows. agent-ingest calls this after authenticating the agent; the company, device,
--    agent version and source come from the request, never from the rows. At most 100 rows per
--    call and 120 per device per minute; the rest are counted in one 'ingest.logs_dropped' row.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agent_log_quota (
  company_id   uuid NOT NULL,
  device_id    text NOT NULL,
  window_start timestamptz NOT NULL,
  n            integer NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, device_id)
);
REVOKE ALL ON public.agent_log_quota FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.agent_log_quota ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.log_write_agent(
  _company_id uuid, _device_id text, _agent_version text, _correlation_id uuid, _rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_per_minute constant int := 120;
  v_minute timestamptz := date_trunc('minute', now());
  v_used int;
  v_allowed int;
  v_total int;
  v_dropped int := 0;
  v_rows jsonb := '[]'::jsonb;
  r jsonb;
  v_module text;
  v_result jsonb;
BEGIN
  IF _company_id IS NULL OR _device_id IS NULL OR length(_device_id) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'log_write_agent: company and device are required' USING ERRCODE = '22023';
  END IF;
  IF _rows IS NULL OR jsonb_typeof(_rows) <> 'array' THEN
    RAISE EXCEPTION 'log_write_agent: rows must be a JSON array' USING ERRCODE = '22023';
  END IF;
  v_total := jsonb_array_length(_rows);
  IF v_total > 100 THEN
    RAISE EXCEPTION 'log_write_agent: at most 100 rows per call' USING ERRCODE = '22023';
  END IF;
  IF v_total = 0 THEN
    RETURN jsonb_build_object('inserted', 0, 'merged', 0, 'rejected', 0, 'dropped', 0, 'errors', '[]'::jsonb);
  END IF;

  -- Per-device budget for the current minute (row lock serialises one device's requests).
  INSERT INTO public.agent_log_quota AS q (company_id, device_id, window_start, n)
  VALUES (_company_id, _device_id, v_minute, 0)
  ON CONFLICT (company_id, device_id) DO UPDATE
    SET window_start = v_minute, n = CASE WHEN q.window_start = v_minute THEN q.n ELSE 0 END
  RETURNING n INTO v_used;
  v_allowed := greatest(0, c_per_minute - v_used);
  v_dropped := greatest(0, v_total - v_allowed);
  UPDATE public.agent_log_quota SET n = n + least(v_total, v_allowed)
  WHERE company_id = _company_id AND device_id = _device_id;

  FOR r IN SELECT value FROM jsonb_array_elements(_rows) WITH ORDINALITY AS t(value, i) WHERE i <= v_allowed ORDER BY i LOOP
    IF jsonb_typeof(r) <> 'object' THEN
      v_rows := v_rows || jsonb_build_array(r);   -- log_write rejects and counts it
      CONTINUE;
    END IF;
    v_module := lower(coalesce(r->>'module', ''));
    IF v_module !~ '^agent(\.[a-z0-9_.-]{1,57})?$' THEN
      v_module := 'agent.unknown';
    END IF;
    v_rows := v_rows || jsonb_build_array(
      (r - 'source' - 'company_id' - 'device_id' - 'agent_version' - 'actor_id' - 'ts' - 'level')
      || jsonb_build_object(
           'source', 'agent',
           'module', v_module,
           'company_id', _company_id,
           'device_id', _device_id,
           'agent_version', _agent_version,
           'occurred_at', coalesce(r->'ts', r->'occurred_at'),
           'severity', coalesce(r->'level', r->'severity'),
           'correlation_id', coalesce(nullif(r->>'correlation_id', ''), _correlation_id::text)));
  END LOOP;

  v_result := public.log_write(v_rows);

  IF v_dropped > 0 THEN
    PERFORM public.log_write(jsonb_build_array(jsonb_build_object(
      'severity', 'warn', 'source', 'edge', 'module', 'edge.ingest', 'event', 'ingest.logs_dropped',
      'message', 'Agent log rows dropped: per-device limit reached',
      'company_id', _company_id, 'device_id', _device_id, 'agent_version', _agent_version,
      'correlation_id', _correlation_id, 'repeat', v_dropped,
      'context', jsonb_build_object('limit_per_minute', c_per_minute))));
  END IF;

  RETURN v_result || jsonb_build_object('dropped', v_dropped);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.log_write_agent(uuid, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_write_agent(uuid, text, text, uuid, jsonb) TO service_role;
