-- System Status → Log System, phase 3 (tasks/system-status-logs.md, sections 2.4 and 2.7): the read
-- side. Every function is SECURITY DEFINER, checks the caller first and fails closed (42501):
--   company admins and auditors see their own company's rows only; platform admins see every
--   company and the platform-wide rows (company_id NULL), or one company via _company_id.
--   Export, agent health: admins (and platform admins) only. Delete: platform admins only.
-- Export is an audited, paged RPC (the console builds the file) instead of the edge function in
-- the plan: same rules, one service fewer. The overview card has its own function
-- (system_logs_summary) so system_status stays as it is.
-- Time limit: the authenticated role's statement_timeout (8 s); a SET inside a function would not
-- apply to the statement already running.
-- Forward-only, safe to re-run.

-- ---------------------------------------------------------------------------
-- Helpers (not callable through the API)
-- ---------------------------------------------------------------------------

-- Effective scope for the caller. company_id NULL with all_companies = true: platform admin, all.
CREATE OR REPLACE FUNCTION public._system_logs_scope(_company_id uuid, _admin_only boolean)
RETURNS TABLE (company_id uuid, all_companies boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'sign in required' USING ERRCODE = '42501';
  END IF;
  IF public.is_platform_admin() THEN
    RETURN QUERY SELECT _company_id, _company_id IS NULL;
    RETURN;
  END IF;
  v_company := public.get_user_company_id(auth.uid());
  IF v_company IS NULL OR NOT public.has_any_role(
       CASE WHEN _admin_only THEN ARRAY['admin'] ELSE ARRAY['admin', 'auditor'] END::public.app_role[]) THEN
    RAISE EXCEPTION 'not allowed to %', CASE WHEN _admin_only THEN 'do this' ELSE 'read system logs' END
      USING ERRCODE = '42501';
  END IF;
  IF _company_id IS NOT NULL AND _company_id <> v_company THEN
    RAISE EXCEPTION 'not allowed to read another company''s logs' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT v_company, false;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._system_logs_scope(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._system_logs_check_range(_from timestamptz, _to timestamptz)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF _from IS NULL OR _to IS NULL OR _from >= _to THEN
    RAISE EXCEPTION 'from and to are required, from before to' USING ERRCODE = '22023';
  END IF;
  IF _to - _from > interval '31 days' THEN
    RAISE EXCEPTION 'the time range can be at most 31 days' USING ERRCODE = '22023';
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._system_logs_check_range(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- Search text: trimmed; under 2 characters means no search; over 200 is refused.
CREATE OR REPLACE FUNCTION public._system_logs_q(_q text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v text := btrim(coalesce(_q, ''));
BEGIN
  IF length(v) > 200 THEN
    RAISE EXCEPTION 'search text can be at most 200 characters' USING ERRCODE = '22023';
  END IF;
  RETURN CASE WHEN length(v) < 2 THEN NULL ELSE v END;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._system_logs_q(text) FROM PUBLIC, anon, authenticated, service_role;

-- WHERE clause over fixed parameters, only for the filters given (so each plan fits its query):
--   $1 company  $2 from  $3 to  $4 severities  $5 sources  $6 modules  $7 device  $8 correlation
--   $9 search   $10 cursor time  $11 cursor id  $12 since id  $13 limit
CREATE OR REPLACE FUNCTION public._system_logs_where(
  _all boolean, _with_severity boolean, _severities smallint[], _sources text[], _modules text[],
  _device_id text, _correlation_id uuid, _q text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT 'occurred_at >= $2 AND occurred_at < $3'
    || CASE WHEN _all THEN '' ELSE ' AND company_id = $1' END
    || CASE WHEN _with_severity AND cardinality(_severities) > 0 THEN ' AND severity = ANY($4)' ELSE '' END
    || CASE WHEN cardinality(_sources) > 0 THEN ' AND source = ANY($5)' ELSE '' END
    || CASE WHEN cardinality(_modules) > 0 THEN ' AND module = ANY($6)' ELSE '' END
    || CASE WHEN _device_id IS NOT NULL THEN ' AND device_id = $7' ELSE '' END
    || CASE WHEN _correlation_id IS NOT NULL THEN ' AND correlation_id = $8' ELSE '' END
    || CASE WHEN _q IS NOT NULL THEN ' AND search @@ websearch_to_tsquery(''simple'', $9)' ELSE '' END
$$;
REVOKE EXECUTE ON FUNCTION public._system_logs_where(boolean, boolean, smallint[], text[], text[], text, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- One page of rows, newest first (keyset on occurred_at, id), or rows newer than _since_id (tail).
CREATE OR REPLACE FUNCTION public._system_logs_page(
  _company_id uuid, _all boolean, _from timestamptz, _to timestamptz, _severities smallint[], _sources text[],
  _modules text[], _device_id text, _correlation_id uuid, _q text, _cursor jsonb, _since_id bigint, _limit integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_where text := public._system_logs_where(_all, true, _severities, _sources, _modules, _device_id, _correlation_id, _q);
  v_cat timestamptz;
  v_cid bigint;
  v_order text := 'occurred_at DESC, id DESC';
  v_rows jsonb;
  v_last jsonb;
  v_more boolean := false;
BEGIN
  IF _since_id IS NOT NULL THEN
    v_where := v_where || ' AND id > $12';
    v_order := 'id ASC';
  ELSIF _cursor IS NOT NULL THEN
    BEGIN
      v_cat := (_cursor->>'occurred_at')::timestamptz;
      v_cid := (_cursor->>'id')::bigint;
    EXCEPTION WHEN others THEN
      v_cat := NULL;
    END;
    IF v_cat IS NULL OR v_cid IS NULL THEN
      RAISE EXCEPTION 'cursor is invalid' USING ERRCODE = '22023';
    END IF;
    v_where := v_where || ' AND (occurred_at, id) < ($10, $11)';
  END IF;

  EXECUTE format(
    'SELECT coalesce(jsonb_agg(to_jsonb(s) - ''search'' ORDER BY %s), ''[]''::jsonb)
     FROM (SELECT * FROM public.system_logs WHERE %s ORDER BY %s LIMIT $13 + 1) s',
    v_order, v_where, v_order)
  INTO v_rows
  USING _company_id, _from, _to, _severities, _sources, _modules, _device_id, _correlation_id, _q, v_cat, v_cid,
        _since_id, _limit;

  IF jsonb_array_length(v_rows) > _limit THEN
    v_more := true;
    v_rows := v_rows - _limit;          -- drop the extra row fetched to detect "more"
  END IF;
  v_last := v_rows -> (jsonb_array_length(v_rows) - 1);
  RETURN jsonb_build_object(
    'rows', v_rows,
    'more', v_more,
    'next_cursor', CASE WHEN v_more AND _since_id IS NULL
                        THEN jsonb_build_object('occurred_at', v_last->'occurred_at', 'id', v_last->'id') END);
END;
$$;
REVOKE EXECUTE ON FUNCTION public._system_logs_page(uuid, boolean, timestamptz, timestamptz, smallint[], text[], text[], text,
  uuid, text, jsonb, bigint, integer) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- system_logs_query: the Logs table. _group = one row per fingerprint (count, first/last seen,
-- newest row). _since_id = rows written after that id (live tail), oldest first.
-- Returns {rows, more, next_cursor}.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.system_logs_query(
  _from timestamptz, _to timestamptz, _severities smallint[] DEFAULT NULL, _sources text[] DEFAULT NULL,
  _modules text[] DEFAULT NULL, _device_id text DEFAULT NULL, _correlation_id uuid DEFAULT NULL, _q text DEFAULT NULL,
  _group boolean DEFAULT false, _cursor jsonb DEFAULT NULL, _since_id bigint DEFAULT NULL, _limit integer DEFAULT 100,
  _company_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope record;
  v_q text := public._system_logs_q(_q);
  v_limit int := least(greatest(coalesce(_limit, 100), 1), 500);
  v_device text := nullif(btrim(coalesce(_device_id, '')), '');
  v_rows jsonb;
BEGIN
  SELECT * INTO v_scope FROM public._system_logs_scope(_company_id, false);
  PERFORM public._system_logs_check_range(_from, _to);

  IF coalesce(_group, false) THEN
    EXECUTE format(
      'SELECT coalesce(jsonb_agg(g ORDER BY g.last_at DESC), ''[]''::jsonb) FROM (
         SELECT fingerprint, count(*) AS rows, sum(repeat_count) AS occurrences, min(occurred_at) AS first_at,
                max(occurred_at) AS last_at, max(severity) AS severity,
                (array_agg(to_jsonb(s) - ''search'' ORDER BY occurred_at DESC, id DESC))[1] AS latest
         FROM public.system_logs s WHERE %s GROUP BY fingerprint ORDER BY max(occurred_at) DESC LIMIT $13) g',
      public._system_logs_where(v_scope.all_companies, true, _severities, _sources, _modules, v_device, _correlation_id, v_q))
    INTO v_rows
    USING v_scope.company_id, _from, _to, _severities, _sources, _modules, v_device, _correlation_id, v_q,
          NULL::timestamptz, NULL::bigint, NULL::bigint, v_limit;
    RETURN jsonb_build_object('rows', v_rows, 'more', false, 'next_cursor', NULL, 'grouped', true);
  END IF;

  RETURN public._system_logs_page(v_scope.company_id, v_scope.all_companies, _from, _to, _severities, _sources, _modules,
    v_device, _correlation_id, v_q, _cursor, _since_id, v_limit);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.system_logs_query(timestamptz, timestamptz, smallint[], text[], text[], text, uuid, text,
  boolean, jsonb, bigint, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.system_logs_query(timestamptz, timestamptz, smallint[], text[], text[], text, uuid, text,
  boolean, jsonb, bigint, integer, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- system_logs_facets: counts for the toolbar and the histogram (occurrences = sum of repeats).
-- by_severity ignores the severity filter, so every chip shows what it would add.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.system_logs_facets(
  _from timestamptz, _to timestamptz, _severities smallint[] DEFAULT NULL, _sources text[] DEFAULT NULL,
  _modules text[] DEFAULT NULL, _device_id text DEFAULT NULL, _correlation_id uuid DEFAULT NULL, _q text DEFAULT NULL,
  _company_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope record;
  v_q text := public._system_logs_q(_q);
  v_device text := nullif(btrim(coalesce(_device_id, '')), '');
  v_all text;
  v_nosev text;
  v_bucket interval;
  v_by_sev jsonb;
  v_by_src jsonb;
  v_mods jsonb;
  v_devs jsonb;
  v_hist jsonb;
BEGIN
  SELECT * INTO v_scope FROM public._system_logs_scope(_company_id, false);
  PERFORM public._system_logs_check_range(_from, _to);
  v_all := public._system_logs_where(v_scope.all_companies, true, _severities, _sources, _modules, v_device, _correlation_id, v_q);
  v_nosev := public._system_logs_where(v_scope.all_companies, false, _severities, _sources, _modules, v_device, _correlation_id, v_q);
  v_bucket := CASE
    WHEN _to - _from <= interval '2 hours' THEN interval '1 minute'
    WHEN _to - _from <= interval '2 days' THEN interval '15 minutes'
    WHEN _to - _from <= interval '7 days' THEN interval '1 hour'
    ELSE interval '6 hours' END;

  EXECUTE format('SELECT coalesce(jsonb_object_agg(severity, n), ''{}''::jsonb) FROM (
                    SELECT severity, sum(repeat_count) AS n FROM public.system_logs WHERE %s GROUP BY severity) t', v_nosev)
    INTO v_by_sev USING v_scope.company_id, _from, _to, _severities, _sources, _modules, v_device, _correlation_id, v_q;
  EXECUTE format('SELECT coalesce(jsonb_object_agg(source, n), ''{}''::jsonb) FROM (
                    SELECT source, sum(repeat_count) AS n FROM public.system_logs WHERE %s GROUP BY source) t', v_all)
    INTO v_by_src USING v_scope.company_id, _from, _to, _severities, _sources, _modules, v_device, _correlation_id, v_q;
  EXECUTE format('SELECT coalesce(jsonb_agg(jsonb_build_object(''module'', module, ''n'', n) ORDER BY n DESC, module), ''[]''::jsonb)
                  FROM (SELECT module, sum(repeat_count) AS n FROM public.system_logs WHERE %s
                        GROUP BY module ORDER BY 2 DESC, 1 LIMIT 20) t', v_all)
    INTO v_mods USING v_scope.company_id, _from, _to, _severities, _sources, _modules, v_device, _correlation_id, v_q;
  EXECUTE format('SELECT coalesce(jsonb_agg(jsonb_build_object(''device_id'', device_id, ''n'', n) ORDER BY n DESC, device_id), ''[]''::jsonb)
                  FROM (SELECT device_id, sum(repeat_count) AS n FROM public.system_logs WHERE %s AND device_id IS NOT NULL
                        GROUP BY device_id ORDER BY 2 DESC, 1 LIMIT 20) t', v_all)
    INTO v_devs USING v_scope.company_id, _from, _to, _severities, _sources, _modules, v_device, _correlation_id, v_q;
  EXECUTE format('SELECT coalesce(jsonb_agg(jsonb_build_object(''bucket'', b, ''sev10'', s10, ''sev20'', s20, ''sev30'', s30,
                    ''sev40'', s40, ''sev50'', s50) ORDER BY b), ''[]''::jsonb)
                  FROM (SELECT date_bin(%L::interval, occurred_at, timestamptz ''2000-01-01 00:00:00+00'') AS b,
                               coalesce(sum(repeat_count) FILTER (WHERE severity = 10), 0) AS s10,
                               coalesce(sum(repeat_count) FILTER (WHERE severity = 20), 0) AS s20,
                               coalesce(sum(repeat_count) FILTER (WHERE severity = 30), 0) AS s30,
                               coalesce(sum(repeat_count) FILTER (WHERE severity = 40), 0) AS s40,
                               coalesce(sum(repeat_count) FILTER (WHERE severity = 50), 0) AS s50
                        FROM public.system_logs WHERE %s GROUP BY 1) t', v_bucket, v_all)
    INTO v_hist USING v_scope.company_id, _from, _to, _severities, _sources, _modules, v_device, _correlation_id, v_q;

  RETURN jsonb_build_object('by_severity', v_by_sev, 'by_source', v_by_src, 'top_modules', v_mods,
                            'top_devices', v_devs, 'bucket_seconds', extract(epoch FROM v_bucket)::int, 'histogram', v_hist);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.system_logs_facets(timestamptz, timestamptz, smallint[], text[], text[], text, uuid, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.system_logs_facets(timestamptz, timestamptz, smallint[], text[], text[], text, uuid, text, uuid)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- system_logs_export: one page (≤ 2000 rows) for an export file. Admins only (auditors read but do
-- not export). The first page (no cursor) writes the audit event: filters and format, never rows.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.system_logs_export(
  _from timestamptz, _to timestamptz, _format text, _severities smallint[] DEFAULT NULL, _sources text[] DEFAULT NULL,
  _modules text[] DEFAULT NULL, _device_id text DEFAULT NULL, _correlation_id uuid DEFAULT NULL, _q text DEFAULT NULL,
  _cursor jsonb DEFAULT NULL, _company_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope record;
  v_q text := public._system_logs_q(_q);
  v_device text := nullif(btrim(coalesce(_device_id, '')), '');
BEGIN
  SELECT * INTO v_scope FROM public._system_logs_scope(_company_id, true);
  PERFORM public._system_logs_check_range(_from, _to);
  IF _format IS NULL OR _format NOT IN ('csv', 'ndjson') THEN
    RAISE EXCEPTION 'format must be csv or ndjson' USING ERRCODE = '22023';
  END IF;
  IF _cursor IS NULL THEN
    PERFORM public._audit_insert(v_scope.company_id, auth.uid(), 'user', 'system_logs.exported', 'system_logs', NULL,
      'success', NULL, jsonb_build_object(
        'format', _format, 'from', _from, 'to', _to, 'severities', to_jsonb(_severities), 'sources', to_jsonb(_sources),
        'modules', to_jsonb(_modules), 'device_id', v_device, 'correlation_id', _correlation_id,
        'search', v_q IS NOT NULL, 'all_companies', v_scope.all_companies));
  END IF;
  RETURN public._system_logs_page(v_scope.company_id, v_scope.all_companies, _from, _to, _severities, _sources, _modules,
    v_device, _correlation_id, v_q, _cursor, NULL, 2000);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.system_logs_export(timestamptz, timestamptz, text, smallint[], text[], text[], text, uuid, text,
  jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.system_logs_export(timestamptz, timestamptz, text, smallint[], text[], text[], text, uuid, text,
  jsonb, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- system_logs_delete: platform admins only. Deletes rows older than _before up to _max_severity,
-- never errors or criticals from the last 7 days; at most 10 000 rows per call ({deleted, more}).
-- _company_id NULL = every company and the platform-wide rows. Audited with filters, count, reason.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.system_logs_delete(
  _before timestamptz, _max_severity smallint, _reason text, _company_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_batch constant int := 10000;
  v_reason text := btrim(coalesce(_reason, ''));
  v_n int;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'only platform admins can delete system logs' USING ERRCODE = '42501';
  END IF;
  IF _before IS NULL OR _before > now() THEN
    RAISE EXCEPTION 'before must be a time in the past' USING ERRCODE = '22023';
  END IF;
  IF _max_severity IS NULL OR _max_severity NOT IN (10, 20, 30, 40, 50) THEN
    RAISE EXCEPTION 'max severity must be 10, 20, 30, 40 or 50' USING ERRCODE = '22023';
  END IF;
  IF length(v_reason) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'reason must be 10-500 characters' USING ERRCODE = '22023';
  END IF;

  WITH victims AS (
    SELECT s.occurred_at, s.id FROM public.system_logs s
    WHERE s.occurred_at < _before
      AND s.severity <= _max_severity
      AND NOT (s.severity >= 40 AND s.occurred_at > now() - interval '7 days')
      AND (_company_id IS NULL OR s.company_id = _company_id)
    LIMIT c_batch)
  DELETE FROM public.system_logs s USING victims v WHERE s.occurred_at = v.occurred_at AND s.id = v.id;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  PERFORM public._audit_insert(_company_id, auth.uid(), 'user', 'system_logs.deleted', 'system_logs', NULL, 'success',
    v_reason, jsonb_build_object('before', _before, 'max_severity', _max_severity, 'all_companies', _company_id IS NULL,
                                 'deleted', v_n));
  RETURN jsonb_build_object('deleted', v_n, 'more', v_n = c_batch);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.system_logs_delete(timestamptz, smallint, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.system_logs_delete(timestamptz, smallint, text, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- agent_health: one row per device that reports self-metrics (agents 4.6.1+), with flags.
-- Admins only. _sort: rss | cpu | loop | backlog | fails | last_seen. Returns
-- {rows, devices_without_metrics, latest_version}.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._agent_version_parts(_v text)
RETURNS int[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE WHEN _v ~ '^[0-9]{1,6}(\.[0-9]{1,6}){0,3}' THEN
    string_to_array(substring(_v FROM '^[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}'), '.')::int[] END
$$;
REVOKE EXECUTE ON FUNCTION public._agent_version_parts(text) FROM PUBLIC, anon, authenticated, service_role;

-- Why a device needs attention. One definition for the Agents view and the overview count.
-- _latest: the newest agent version among the devices in scope (NULL = skip "outdated").
CREATE OR REPLACE FUNCTION public._agent_health_flags(h public.device_health, _latest int[])
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN h.rss_mb > 300 THEN 'memory' END,
    CASE WHEN h.cpu_pct > 15 THEN 'cpu' END,
    CASE WHEN h.loop_max_ms > 30000 THEN 'loop_stall' END,
    CASE WHEN h.queue_events > 200 THEN 'backlog' END,
    CASE WHEN h.send_fail_streak >= 3 THEN 'send_failures' END,
    CASE WHEN coalesce(h.clock_jump_s, 0) <> 0 THEN 'clock_jump' END,
    CASE WHEN coalesce(h.auth_refused, 0) > 0 THEN 'refused' END,
    CASE WHEN _latest IS NOT NULL AND public._agent_version_parts(h.agent_version) < _latest THEN 'outdated' END,
    CASE WHEN h.reported_at < now() - interval '15 minutes' THEN 'no_recent_heartbeat' END
  ], NULL)
$$;
REVOKE EXECUTE ON FUNCTION public._agent_health_flags(public.device_health, int[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.agent_health(_sort text DEFAULT 'last_seen', _limit integer DEFAULT 200,
                                               _company_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope record;
  v_limit int := least(greatest(coalesce(_limit, 200), 1), 500);
  v_order text := CASE coalesce(_sort, 'last_seen')
    WHEN 'rss' THEN 'h.rss_mb DESC NULLS LAST'
    WHEN 'cpu' THEN 'h.cpu_pct DESC NULLS LAST'
    WHEN 'loop' THEN 'h.loop_max_ms DESC NULLS LAST'
    WHEN 'backlog' THEN 'h.queue_events DESC NULLS LAST'
    WHEN 'fails' THEN 'h.send_fail_streak DESC NULLS LAST'
    WHEN 'last_seen' THEN 'h.reported_at DESC'
  END;
  v_latest int[];
  v_rows jsonb;
  v_without bigint;
BEGIN
  SELECT * INTO v_scope FROM public._system_logs_scope(_company_id, true);
  IF v_order IS NULL THEN
    RAISE EXCEPTION 'sort must be rss, cpu, loop, backlog, fails or last_seen' USING ERRCODE = '22023';
  END IF;

  SELECT max(public._agent_version_parts(h.agent_version)) INTO v_latest
  FROM public.device_health h WHERE v_scope.all_companies OR h.company_id = v_scope.company_id;

  EXECUTE format(
    'SELECT coalesce(jsonb_agg(r ORDER BY ord), ''[]''::jsonb) FROM (
       SELECT row_number() OVER (ORDER BY %s, h.device_id) AS ord,
              h.company_id, h.device_id, d.username, d.os, d.status, d.last_seen, h.agent_version, h.reported_at,
              h.rss_mb, h.cpu_pct, h.threads, h.handles, h.loop_max_ms, h.loop_p95_ms, h.queue_events, h.spool_bytes,
              h.dropped_events, h.send_fail_streak, h.last_http_status, h.clock_jump_s, h.auth_refused,
              h.metrics->>''log_level'' AS log_level,
              public._agent_health_flags(h, $2) AS flags
       FROM public.device_health h
       JOIN public.devices d ON d.company_id = h.company_id AND d.device_id = h.device_id
       WHERE $3 OR h.company_id = $1
       ORDER BY %s, h.device_id LIMIT $4) r', v_order, v_order)
  INTO v_rows USING v_scope.company_id, v_latest, v_scope.all_companies, v_limit;

  SELECT count(*) INTO v_without FROM public.devices d
  WHERE (v_scope.all_companies OR d.company_id = v_scope.company_id)
    AND NOT EXISTS (SELECT 1 FROM public.device_health h WHERE h.company_id = d.company_id AND h.device_id = d.device_id);

  RETURN jsonb_build_object('rows', v_rows, 'devices_without_metrics', v_without,
                            'latest_version', array_to_string(v_latest, '.'));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.agent_health(text, integer, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agent_health(text, integer, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- system_logs_summary: the Overview card. Admins and auditors.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.system_logs_summary(_company_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_scope record;
  v_latest int[];
  v_out jsonb;
BEGIN
  SELECT * INTO v_scope FROM public._system_logs_scope(_company_id, false);
  SELECT max(public._agent_version_parts(h.agent_version)) INTO v_latest
  FROM public.device_health h WHERE v_scope.all_companies OR h.company_id = v_scope.company_id;
  WITH scoped AS (
    SELECT * FROM public.system_logs s
    WHERE s.occurred_at >= now() - interval '24 hours' AND s.occurred_at < now() + interval '1 day'
      AND (v_scope.all_companies OR s.company_id = v_scope.company_id)
  )
  SELECT jsonb_build_object(
    'errors_1h', (SELECT coalesce(sum(repeat_count), 0) FROM scoped WHERE severity >= 40 AND occurred_at >= now() - interval '1 hour'),
    'errors_24h', (SELECT coalesce(sum(repeat_count), 0) FROM scoped WHERE severity >= 40),
    'warnings_24h', (SELECT coalesce(sum(repeat_count), 0) FROM scoped WHERE severity = 30),
    'top_errors', (SELECT coalesce(jsonb_agg(t ORDER BY t.n DESC), '[]'::jsonb) FROM (
                     SELECT fingerprint, max(module) AS module, (array_agg(message ORDER BY occurred_at DESC))[1] AS message,
                            sum(repeat_count) AS n, max(occurred_at) AS last_at
                     FROM scoped WHERE severity >= 40 GROUP BY fingerprint ORDER BY 4 DESC LIMIT 3) t),
    'newest_critical', (SELECT jsonb_build_object('occurred_at', occurred_at, 'module', module, 'message', message,
                                                  'device_id', device_id, 'correlation_id', correlation_id)
                        FROM scoped WHERE severity = 50 ORDER BY occurred_at DESC LIMIT 1),
    'agents_unhealthy', (SELECT count(*) FROM public.device_health h
                         WHERE (v_scope.all_companies OR h.company_id = v_scope.company_id)
                           AND cardinality(public._agent_health_flags(h, v_latest)) > 0))
  INTO v_out;
  RETURN v_out;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.system_logs_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.system_logs_summary(uuid) TO authenticated;
