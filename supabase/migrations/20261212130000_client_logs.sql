-- System Status → Log System, phase 4 (tasks/system-status-logs.md, 2.3 "Web app"): errors from the
-- web console. One RPC, log_client_event, for signed-in users of a company:
--   * company_id and actor_id come from auth.uid(), never from the caller; source is always 'web';
--     the module must be web or web.<route>, anything else becomes web.unknown.
--   * occurred_at is the server's time (browser clocks are not trusted).
--   * Warnings and above only (30-50). Message cut to 500 characters, stack to 8 kB, context
--     dropped when over 2 kB. log_write redacts and merges repeats as for every other source.
--   * At most 30 rows per user per minute (counter row per user, reset each minute). The first
--     refused call in a minute writes one web.logs_dropped row; later ones only count.
-- Users without a company or not yet approved are refused (a sign-up would otherwise write
-- platform-wide rows). Forward-only, safe to re-run.

CREATE TABLE IF NOT EXISTS public.client_log_quota (
  user_id      uuid PRIMARY KEY,
  window_start timestamptz NOT NULL,
  n            integer NOT NULL DEFAULT 0
);
REVOKE ALL ON public.client_log_quota FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.client_log_quota ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.log_client_event(
  _severity smallint, _module text, _message text, _event text DEFAULT NULL, _stack text DEFAULT NULL,
  _correlation_id uuid DEFAULT NULL, _context jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_per_minute constant int := 30;
  v_uid uuid := auth.uid();
  v_company uuid;
  v_minute timestamptz := date_trunc('minute', now());
  v_used int;
  v_module text := lower(btrim(coalesce(_module, '')));
  v_event text := nullif(lower(btrim(coalesce(_event, ''))), '');
  v_message text := btrim(coalesce(_message, ''));
  v_context jsonb := _context;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'sign in required' USING ERRCODE = '42501';
  END IF;
  v_company := public.get_user_company_id(v_uid);
  IF v_company IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = v_uid AND p.status = 'approved') THEN
    RAISE EXCEPTION 'only approved members of a company can report errors' USING ERRCODE = '42501';
  END IF;
  IF _severity IS NULL OR _severity NOT IN (30, 40, 50) THEN
    RAISE EXCEPTION 'severity must be 30, 40 or 50' USING ERRCODE = '22023';
  END IF;
  IF v_message = '' THEN
    RAISE EXCEPTION 'message is required' USING ERRCODE = '22023';
  END IF;
  IF v_module !~ '^web(\.[a-z0-9_-]{1,40}){0,4}$' OR length(v_module) > 64 THEN
    v_module := 'web.unknown';
  END IF;
  IF v_event IS NOT NULL AND v_event !~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$' THEN
    v_event := NULL;
  END IF;
  IF v_context IS NOT NULL AND (jsonb_typeof(v_context) <> 'object' OR octet_length(v_context::text) > 2048) THEN
    v_context := jsonb_build_object('_dropped', 'context was not an object or over 2 kB');
  END IF;

  -- Per-user budget for the current minute (the row lock serialises one user's calls).
  INSERT INTO public.client_log_quota AS q (user_id, window_start, n)
  VALUES (v_uid, v_minute, 1)
  ON CONFLICT (user_id) DO UPDATE
    SET window_start = v_minute, n = CASE WHEN q.window_start = v_minute THEN q.n + 1 ELSE 1 END
  RETURNING n - 1 INTO v_used;

  IF v_used >= c_per_minute THEN
    IF v_used = c_per_minute THEN
      PERFORM public.log_write(jsonb_build_array(jsonb_build_object(
        'severity', 30, 'source', 'web', 'module', 'web', 'event', 'web.logs_dropped',
        'message', 'Web console error reports dropped: per-user limit reached',
        'company_id', v_company, 'actor_id', v_uid,
        'context', jsonb_build_object('limit_per_minute', c_per_minute))));
    END IF;
    RETURN jsonb_build_object('accepted', 0, 'dropped', 1);
  END IF;

  v_result := public.log_write(jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
    'severity', _severity,
    'source', 'web',
    'module', v_module,
    'event', v_event,
    'message', left(v_message, 500),
    'stack', left(nullif(_stack, ''), 8192),
    'correlation_id', _correlation_id,
    'company_id', v_company,
    'actor_id', v_uid,
    'context', v_context))));
  RETURN jsonb_build_object('accepted', coalesce((v_result->>'inserted')::int, 0) + coalesce((v_result->>'merged')::int, 0),
                            'dropped', 0, 'rejected', coalesce((v_result->>'rejected')::int, 0));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.log_client_event(smallint, text, text, text, text, uuid, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.log_client_event(smallint, text, text, text, text, uuid, jsonb) TO authenticated;
