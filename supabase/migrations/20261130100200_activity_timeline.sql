-- Roadmap Phase 1: unified activity timeline, app/site classification, privacy rules.
-- Event `ts` is Unix seconds (UTC) as sent by agents; the API returns UTC and the console
-- renders in an explicitly selected IANA time zone.

-- ---------------------------------------------------------------------------
-- Shared matching semantics (also implemented in supabase/functions/_shared/privacy.ts).
-- No regular expressions: avoids ReDoS and keeps SQL and TypeScript behaviour identical.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.text_matches(_match_type text, _pattern text, _value text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN _pattern IS NULL OR _value IS NULL OR _pattern = '' THEN false
    WHEN _match_type = 'exact'    THEN lower(_value) = lower(_pattern)
    WHEN _match_type = 'contains' THEN strpos(lower(_value), lower(_pattern)) > 0
    WHEN _match_type = 'prefix'   THEN left(lower(_value), length(_pattern)) = lower(_pattern)
    WHEN _match_type = 'domain_suffix' THEN
      lower(_value) = lower(_pattern) OR right(lower(_value), length(_pattern) + 1) = '.' || lower(_pattern)
    ELSE false
  END
$$;

-- ---------------------------------------------------------------------------
-- Classification rules (apps and domains -> category). app_rules stays as a fallback.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.classification_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('app', 'domain')),
  match_type  text NOT NULL CHECK (match_type IN ('exact', 'contains', 'prefix', 'domain_suffix')),
  pattern     text NOT NULL CHECK (length(btrim(pattern)) BETWEEN 1 AND 256),
  category    text NOT NULL CHECK (category ~ '^[a-z0-9][a-z0-9 _-]{0,63}$'),
  priority    integer NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 10000),
  enabled     boolean NOT NULL DEFAULT true,
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'domain' OR match_type <> 'domain_suffix')
);
CREATE UNIQUE INDEX IF NOT EXISTS classification_rules_unique
  ON public.classification_rules (company_id, kind, match_type, lower(pattern));

-- ---------------------------------------------------------------------------
-- Privacy rules: applied by agent-ingest BEFORE persistence (redact the field or drop the event).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.privacy_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  field       text NOT NULL CHECK (field IN ('window_title', 'url', 'domain', 'search_query', 'file_path')),
  match_type  text NOT NULL CHECK (match_type IN ('exact', 'contains', 'prefix', 'domain_suffix')),
  pattern     text NOT NULL CHECK (length(btrim(pattern)) BETWEEN 1 AND 256),
  action      text NOT NULL CHECK (action IN ('redact', 'exclude')),
  description text CHECK (description IS NULL OR length(description) <= 256),
  enabled     boolean NOT NULL DEFAULT true,
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS privacy_rules_company_idx ON public.privacy_rules (company_id) WHERE enabled;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['classification_rules', 'privacy_rules'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "Company members read %1$s" ON public.%1$I', t);
    EXECUTE format('CREATE POLICY "Company members read %1$s" ON public.%1$I FOR SELECT TO authenticated
                    USING (company_id = public.get_user_company_id(auth.uid()))', t);
    EXECUTE format('DROP POLICY IF EXISTS "Admins manage %1$s" ON public.%1$I', t);
    EXECUTE format('CREATE POLICY "Admins manage %1$s" ON public.%1$I FOR ALL TO authenticated
                    USING (company_id = public.get_user_company_id(auth.uid())
                           AND public.has_any_role(ARRAY[''admin'']::public.app_role[]))
                    WITH CHECK (company_id = public.get_user_company_id(auth.uid())
                                AND public.has_any_role(ARRAY[''admin'']::public.app_role[]))', t);
    EXECUTE format('DROP TRIGGER IF EXISTS set_updated_at ON public.%I', t);
    EXECUTE format('CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS audit_row_change ON public.%I', t);
    EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change()', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Indexes for tenant-scoped, time-ordered reads (keyset pagination on (ts, id)).
-- Plain CREATE INDEX locks writes to `events` while it builds; on large tables build them
-- CONCURRENTLY by hand before applying this migration (the IF NOT EXISTS makes that safe).
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS events_company_ts_id_idx ON public.events (company_id, ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS events_company_device_ts_idx ON public.events (company_id, device_id, ts);

-- ---------------------------------------------------------------------------
-- Normalised view of an event payload (agents use a few spellings per field).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.activity_fields(_type text, _data jsonb,
  OUT app text, OUT domain text, OUT title text, OUT url text)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT
    left(NULLIF(btrim(COALESCE(_data ->> 'app_name', _data ->> 'app', _data ->> 'name',
         CASE WHEN _type IN ('web_activity', 'search_query') THEN _data ->> 'browser' END,
         CASE WHEN _type = 'file' THEN _data ->> 'opened_by' END, '')), ''), 256),
    left(lower(NULLIF(btrim(COALESCE(_data ->> 'domain',
         substring(_data ->> 'url' FROM '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/@?#]*@)?([^/:?#]+)'), '')), '')), 256),
    left(NULLIF(btrim(COALESCE(_data ->> 'title', _data ->> 'window_title',
         CASE WHEN _type = 'search_query' THEN _data ->> 'query' END,
         CASE WHEN _type = 'file' THEN _data ->> 'file_name' END,
         _data ->> 'message', '')), ''), 512),
    left(NULLIF(btrim(COALESCE(_data ->> 'url', '')), ''), 1024)
$$;

-- Non-negative whole seconds from a JSON number or numeric string; NULL when absent/invalid
-- (never coerced to 0). Upper bound 7 days.
CREATE OR REPLACE FUNCTION public.jsonb_seconds(_data jsonb, _key text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN jsonb_typeof(_data -> _key) = 'number'
         AND (_data ->> _key)::numeric BETWEEN 0 AND 604800 THEN floor((_data ->> _key)::numeric)::int
    WHEN jsonb_typeof(_data -> _key) = 'string' AND (_data ->> _key) ~ '^[0-9]{1,7}(\.[0-9]+)?$'
         AND (_data ->> _key)::numeric <= 604800 THEN floor((_data ->> _key)::numeric)::int
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION public.classify_activity(_company uuid, _app text, _domain text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT r.category FROM public.classification_rules r
      WHERE r.company_id = _company AND r.enabled
        AND ((r.kind = 'app' AND public.text_matches(r.match_type, r.pattern, _app))
          OR (r.kind = 'domain' AND public.text_matches(r.match_type, r.pattern, _domain)))
      ORDER BY r.priority, r.created_at, r.id
      LIMIT 1),
    (SELECT ar.category FROM public.app_rules ar
      WHERE ar.company_id = _company AND _app IS NOT NULL AND ar.app_name = lower(_app)
      LIMIT 1),
    'uncategorized')
$$;
REVOKE EXECUTE ON FUNCTION public.classify_activity(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Timeline API. SECURITY DEFINER with explicit checks (tenant, approval, license) so that the
-- per-row classification and duration lookups use indexes without RLS re-evaluation.
-- Bounded: range <= 31 days, <= 500 rows per page, keyset cursor on (ts, id) descending.
-- Durations:
--   reported : sent by the agent (web_activity.duration_seconds, idle_seconds, lock_duration, session)
--   derived  : app_usage = time until the next context event on the same device, if <= 15 min
--   unknown  : no reliable end (NULL duration, never 0)
--   instant  : point events (file, usb, install, screenshot, heartbeat, search)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_activity_timeline(
  _from timestamptz,
  _to timestamptz,
  _device_ids text[] DEFAULT NULL,
  _usernames text[] DEFAULT NULL,
  _types text[] DEFAULT NULL,
  _categories text[] DEFAULT NULL,
  _search text DEFAULT NULL,
  _cursor_ts bigint DEFAULT NULL,
  _cursor_id uuid DEFAULT NULL,
  _limit integer DEFAULT 200)
RETURNS TABLE (
  id uuid, device_id text, username text, event_type text, category text,
  app text, domain text, title text, url text,
  start_at timestamptz, end_at timestamptz, start_ts bigint,
  duration_seconds integer, duration_source text, redacted boolean,
  event_ts bigint)  -- raw event time: use (event_ts, id) as the next-page cursor
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_from bigint;
  v_to bigint;
  v_limit int := LEAST(GREATEST(COALESCE(_limit, 200), 1), 500);
  v_search text := NULLIF(btrim(COALESCE(_search, '')), '');
  v_gap constant int := 900;
BEGIN
  IF auth.uid() IS NULL OR v_company IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = auth.uid() AND p.status = 'approved') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT public.current_user_license_valid() THEN
    RAISE EXCEPTION 'License inactive' USING ERRCODE = '42501';
  END IF;
  IF _from IS NULL OR _to IS NULL OR _to <= _from THEN
    RAISE EXCEPTION 'A valid time range is required' USING ERRCODE = '22023';
  END IF;
  IF _to - _from > interval '31 days' THEN
    RAISE EXCEPTION 'Time range must not exceed 31 days' USING ERRCODE = '22023';
  END IF;
  IF (_cursor_ts IS NULL) <> (_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Cursor needs both ts and id' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(_device_ids), 0) > 200 OR COALESCE(cardinality(_usernames), 0) > 200
     OR COALESCE(cardinality(_types), 0) > 50 OR COALESCE(cardinality(_categories), 0) > 50 THEN
    RAISE EXCEPTION 'Too many filter values' USING ERRCODE = '22023';
  END IF;
  IF v_search IS NOT NULL THEN
    IF length(v_search) > 100 THEN
      RAISE EXCEPTION 'Search text must be at most 100 characters' USING ERRCODE = '22023';
    END IF;
    v_search := replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_');
  END IF;
  v_from := floor(extract(epoch FROM _from))::bigint;
  v_to := ceil(extract(epoch FROM _to))::bigint;

  RETURN QUERY
  WITH picked AS (
    SELECT e.id, e.device_id, e.username, e.type, e.ts, e.data, f.app, f.domain, f.title, f.url,
           public.classify_activity(v_company, f.app, f.domain) AS category
    FROM public.events e
    CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
    WHERE e.company_id = v_company
      AND e.ts >= v_from AND e.ts < v_to
      AND (_cursor_ts IS NULL OR (e.ts, e.id) < (_cursor_ts, _cursor_id))
      AND (_device_ids IS NULL OR e.device_id = ANY (_device_ids))
      AND (_usernames IS NULL OR e.username = ANY (_usernames))
      AND (_types IS NULL OR e.type = ANY (_types))
      AND (_categories IS NULL OR public.classify_activity(v_company, f.app, f.domain) = ANY (_categories))
      AND (v_search IS NULL OR concat_ws(' ', f.app, f.title, f.domain, f.url, e.username, e.device_id)
                                ILIKE '%' || v_search || '%' ESCAPE '\')
    ORDER BY e.ts DESC, e.id DESC
    LIMIT v_limit
  )
  SELECT p.id, p.device_id, p.username, p.type, p.category, p.app, p.domain, p.title, p.url,
         to_timestamp(s.start_ts),
         CASE WHEN d.dur IS NULL THEN NULL ELSE to_timestamp(s.start_ts + d.dur) END,
         s.start_ts,
         d.dur,
         CASE
           WHEN p.type NOT IN ('web_activity', 'idle', 'lock', 'unlock', 'session', 'app_usage') THEN 'instant'
           WHEN d.dur IS NULL THEN 'unknown'
           WHEN p.type = 'app_usage' THEN 'derived'
           ELSE 'reported'
         END,
         (p.data ? '_redacted'),
         p.ts
  FROM picked p
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN p.type = 'web_activity' THEN public.jsonb_seconds(p.data, 'duration_seconds')
      WHEN p.type = 'idle' THEN COALESCE(public.jsonb_seconds(p.data, 'idle_seconds'), public.jsonb_seconds(p.data, 'idle_duration'))
      WHEN p.type IN ('lock', 'unlock') THEN public.jsonb_seconds(p.data, 'lock_duration')
      WHEN p.type = 'session' THEN public.jsonb_seconds(p.data, 'duration_seconds')
      WHEN p.type = 'app_usage' THEN (
        SELECT n.ts - p.ts FROM public.events n
        WHERE n.company_id = v_company AND n.device_id = p.device_id
          AND n.ts > p.ts AND n.ts <= p.ts + v_gap
          AND n.type IN ('app_usage', 'idle', 'lock', 'session')
        ORDER BY n.ts LIMIT 1)
      ELSE NULL
    END::integer AS dur  -- RETURNS TABLE declares integer; ts arithmetic is bigint
  ) d
  -- Agents emit web_activity when a visit ends, so a reported duration ends at `ts`.
  CROSS JOIN LATERAL (
    SELECT CASE WHEN p.type = 'web_activity' AND d.dur IS NOT NULL THEN p.ts - d.dur ELSE p.ts END AS start_ts
  ) s
  ORDER BY p.ts DESC, p.id DESC;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.get_activity_timeline(timestamptz, timestamptz, text[], text[], text[], text[], text, bigint, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_activity_timeline(timestamptz, timestamptz, text[], text[], text[], text[], text, bigint, uuid, integer) TO authenticated;

-- Categories present for the caller's company (for filter pickers).
CREATE OR REPLACE FUNCTION public.list_activity_categories()
RETURNS TABLE (category text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT c FROM (
    SELECT r.category AS c FROM public.classification_rules r WHERE r.company_id = public.get_user_company_id(auth.uid())
    UNION SELECT a.category FROM public.app_rules a WHERE a.company_id = public.get_user_company_id(auth.uid())
    UNION SELECT 'uncategorized'
  ) s
  WHERE auth.uid() IS NOT NULL
  ORDER BY 1
$$;
REVOKE EXECUTE ON FUNCTION public.list_activity_categories() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_activity_categories() TO authenticated;
