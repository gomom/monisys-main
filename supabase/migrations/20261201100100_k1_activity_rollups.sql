-- K1 (Kickidler gap analysis G2, G3): productivity rating model, activity catalogue and hourly
-- activity rollups computed from the agent event stream. Forward-only and idempotent.
--
-- Read model (see tasks/k1-foundation.md for the rulings):
--   activity_hourly  : seconds per (company, UTC hour, device, username, item), active and idle
--   activity_items   : (app, domain) catalogue with its category (rule-derived, reclassified on rule changes)
--   activity_categories / department_category_ratings : category -> rating, resolved at read time
-- Employees are resolved at read time through employee_identities, so (re)binding needs no recompute.

-- ---------------------------------------------------------------------------
-- 1. Categories and ratings
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_categories (
  id         uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  key        text NOT NULL CHECK (key ~ '^[a-z0-9][a-z0-9 _-]{0,63}$'),
  label      text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 64),
  rating     text CHECK (rating IN ('productive', 'neutral', 'unproductive')),  -- NULL = undefined
  builtin    boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 1000 CHECK (sort_order BETWEEN 0 AND 100000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, key)
);

CREATE TABLE IF NOT EXISTS public.department_category_ratings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  department_id uuid NOT NULL REFERENCES public.departments(id) ON DELETE CASCADE,
  category_key  text NOT NULL,
  rating        text NOT NULL CHECK (rating IN ('productive', 'neutral', 'unproductive')),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (department_id, category_key),
  FOREIGN KEY (company_id, category_key) REFERENCES public.activity_categories (company_id, key) ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION public.activity_categories_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.key IS DISTINCT FROM OLD.key OR NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'A category key cannot be changed; create a new category instead' USING ERRCODE = '22023';
  END IF;
  NEW.label := btrim(NEW.label);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS activity_categories_guard ON public.activity_categories;
CREATE TRIGGER activity_categories_guard BEFORE UPDATE ON public.activity_categories
  FOR EACH ROW EXECUTE FUNCTION public.activity_categories_guard();

CREATE OR REPLACE FUNCTION public.department_category_ratings_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = NEW.department_id AND d.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Department must belong to the same company' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.department_category_ratings_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS department_category_ratings_guard ON public.department_category_ratings;
CREATE TRIGGER department_category_ratings_guard BEFORE INSERT OR UPDATE ON public.department_category_ratings
  FOR EACH ROW EXECUTE FUNCTION public.department_category_ratings_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['activity_categories', 'department_category_ratings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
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
  END LOOP;
END $$;

-- A category used by a rule always exists in the catalogue (rating undefined until an admin sets it).
CREATE OR REPLACE FUNCTION public.ensure_activity_category()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_key text := lower(btrim(NEW.category));
BEGIN
  IF NEW.company_id IS NOT NULL AND v_key ~ '^[a-z0-9][a-z0-9 _-]{0,63}$' THEN
    INSERT INTO public.activity_categories (company_id, key, label)
    VALUES (NEW.company_id, v_key, left(initcap(replace(v_key, '_', ' ')), 64))
    ON CONFLICT (company_id, key) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.ensure_activity_category() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS ensure_activity_category ON public.classification_rules;
CREATE TRIGGER ensure_activity_category AFTER INSERT OR UPDATE OF category ON public.classification_rules
  FOR EACH ROW EXECUTE FUNCTION public.ensure_activity_category();
DROP TRIGGER IF EXISTS ensure_activity_category ON public.app_rules;
CREATE TRIGGER ensure_activity_category AFTER INSERT OR UPDATE OF category ON public.app_rules
  FOR EACH ROW EXECUTE FUNCTION public.ensure_activity_category();

-- ---------------------------------------------------------------------------
-- 2. Activity catalogue: one row per (app, domain) seen; '' means "none".
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_items (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  app        text NOT NULL DEFAULT '' CHECK (length(app) <= 256),
  domain     text NOT NULL DEFAULT '' CHECK (length(domain) <= 256),
  category   text NOT NULL DEFAULT 'uncategorized',
  first_seen timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, app, domain)
);
CREATE INDEX IF NOT EXISTS activity_items_company_category_idx ON public.activity_items (company_id, category);
ALTER TABLE public.activity_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.activity_items FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.activity_items FROM authenticated;
DROP POLICY IF EXISTS "Company members read activity_items" ON public.activity_items;
CREATE POLICY "Company members read activity_items" ON public.activity_items FOR SELECT TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()));

-- Category of an item: domain rules first (a browser's own app rule must not hide the site),
-- then the legacy app_rules entry for the domain, then app rules.
CREATE OR REPLACE FUNCTION public.item_category(_company uuid, _app text, _domain text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    CASE WHEN _domain IS NOT NULL THEN NULLIF(public.classify_activity(_company, NULL, _domain), 'uncategorized') END,
    CASE WHEN _domain IS NOT NULL THEN
      (SELECT ar.category FROM public.app_rules ar WHERE ar.company_id = _company AND ar.app_name = lower(_domain) LIMIT 1) END,
    public.classify_activity(_company, _app, NULL))
$$;
REVOKE EXECUTE ON FUNCTION public.item_category(uuid, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.reclassify_activity_items(_companies uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_n int;
BEGIN
  UPDATE public.activity_items i SET category = c.cat
  FROM (SELECT x.id, public.item_category(x.company_id, NULLIF(x.app, ''), NULLIF(x.domain, '')) AS cat
        FROM public.activity_items x WHERE x.company_id = ANY (COALESCE(_companies, '{}'))) c
  WHERE i.id = c.id AND i.category IS DISTINCT FROM c.cat;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.reclassify_activity_items(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reclassify_activity_items(uuid[]) TO service_role;

-- Statement-level: one reclassification per company per statement, not per rule row.
CREATE OR REPLACE FUNCTION public.reclassify_on_rule_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_companies uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(DISTINCT company_id) INTO v_companies FROM new_rows;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(DISTINCT company_id) INTO v_companies FROM old_rows;
  ELSE
    SELECT array_agg(DISTINCT s.company_id) INTO v_companies
    FROM (SELECT company_id FROM new_rows UNION SELECT company_id FROM old_rows) s;
  END IF;
  IF v_companies IS NOT NULL THEN
    PERFORM public.reclassify_activity_items(v_companies);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.reclassify_on_rule_change() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['classification_rules', 'app_rules'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS reclassify_items_ins ON public.%I', t);
    EXECUTE format('CREATE TRIGGER reclassify_items_ins AFTER INSERT ON public.%I
                    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
                    EXECUTE FUNCTION public.reclassify_on_rule_change()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS reclassify_items_upd ON public.%I', t);
    EXECUTE format('CREATE TRIGGER reclassify_items_upd AFTER UPDATE ON public.%I
                    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
                    EXECUTE FUNCTION public.reclassify_on_rule_change()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS reclassify_items_del ON public.%I', t);
    EXECUTE format('CREATE TRIGGER reclassify_items_del AFTER DELETE ON public.%I
                    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
                    EXECUTE FUNCTION public.reclassify_on_rule_change()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Default categories and starter rules (decision 3: seeded, editable by admins).
--    Starter rules use priority 1000 so admin rules (default 100) always win.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.seed_activity_defaults(_company uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF _company IS NULL OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = _company) THEN
    RAISE EXCEPTION 'Unknown company' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.activity_categories (company_id, key, label, rating, builtin, sort_order)
  SELECT _company, v.key, v.label, v.rating, true, v.sort_order
  FROM (VALUES
    ('email', 'Email & calendars', 'productive', 10),
    ('office', 'Office suites', 'productive', 20),
    ('business_chat', 'Business chats', 'productive', 30),
    ('video_conferencing', 'Video conferencing', 'productive', 40),
    ('project_management', 'Project management', 'productive', 50),
    ('development', 'Development', 'productive', 60),
    ('devops', 'DevOps & terminals', 'productive', 70),
    ('design', 'Design', 'productive', 80),
    ('crm_erp', 'CRM & ERP', 'productive', 90),
    ('cloud_storage', 'Cloud storage', 'productive', 100),
    ('ai_platforms', 'AI platforms', 'productive', 110),
    ('professional_networks', 'Professional networks', 'neutral', 120),
    ('entertainment', 'Entertainment', 'unproductive', 130),
    ('social_media', 'Social media', 'unproductive', 140),
    ('shopping', 'Shopping', 'unproductive', 150),
    ('sports', 'Sports', 'unproductive', 160),
    -- Legacy app_rules used the rating itself as the category.
    ('productive', 'Productive (legacy rule)', 'productive', 900),
    ('neutral', 'Neutral (legacy rule)', 'neutral', 910),
    ('unproductive', 'Unproductive (legacy rule)', 'unproductive', 920),
    ('uncategorized', 'Uncategorized', NULL, 1000)
  ) AS v(key, label, rating, sort_order)
  ON CONFLICT (company_id, key) DO NOTHING;

  INSERT INTO public.classification_rules (company_id, kind, match_type, pattern, category, priority, created_by)
  SELECT _company, v.kind, v.match_type, v.pattern, v.category, 1000, NULL
  FROM (VALUES
    ('app', 'contains', 'outlook', 'email'), ('app', 'contains', 'thunderbird', 'email'),
    ('app', 'contains', 'microsoft word', 'office'), ('app', 'contains', 'winword', 'office'), ('app', 'contains', 'excel', 'office'),
    ('app', 'contains', 'powerpoint', 'office'), ('app', 'contains', 'onenote', 'office'),
    ('app', 'contains', 'libreoffice', 'office'),
    ('app', 'contains', 'teams', 'business_chat'), ('app', 'contains', 'slack', 'business_chat'),
    ('app', 'contains', 'zoom', 'video_conferencing'), ('app', 'contains', 'webex', 'video_conferencing'),
    ('app', 'contains', 'visual studio', 'development'), ('app', 'exact', 'code', 'development'),
    ('app', 'contains', 'intellij', 'development'), ('app', 'contains', 'pycharm', 'development'),
    ('app', 'contains', 'android studio', 'development'),
    ('app', 'contains', 'powershell', 'devops'), ('app', 'contains', 'terminal', 'devops'),
    ('app', 'contains', 'putty', 'devops'), ('app', 'exact', 'command prompt', 'devops'),
    ('app', 'contains', 'figma', 'design'), ('app', 'contains', 'photoshop', 'design'),
    ('app', 'contains', 'illustrator', 'design'),
    ('domain', 'domain_suffix', 'outlook.office.com', 'email'), ('domain', 'domain_suffix', 'outlook.live.com', 'email'),
    ('domain', 'domain_suffix', 'mail.google.com', 'email'), ('domain', 'domain_suffix', 'calendar.google.com', 'email'),
    ('domain', 'domain_suffix', 'docs.google.com', 'office'), ('domain', 'domain_suffix', 'office.com', 'office'),
    ('domain', 'domain_suffix', 'sharepoint.com', 'office'),
    ('domain', 'domain_suffix', 'slack.com', 'business_chat'), ('domain', 'domain_suffix', 'teams.microsoft.com', 'business_chat'),
    ('domain', 'domain_suffix', 'zoom.us', 'video_conferencing'), ('domain', 'domain_suffix', 'meet.google.com', 'video_conferencing'),
    ('domain', 'domain_suffix', 'atlassian.net', 'project_management'), ('domain', 'domain_suffix', 'trello.com', 'project_management'),
    ('domain', 'domain_suffix', 'asana.com', 'project_management'), ('domain', 'domain_suffix', 'monday.com', 'project_management'),
    ('domain', 'domain_suffix', 'clickup.com', 'project_management'), ('domain', 'domain_suffix', 'notion.so', 'project_management'),
    ('domain', 'domain_suffix', 'github.com', 'development'), ('domain', 'domain_suffix', 'gitlab.com', 'development'),
    ('domain', 'domain_suffix', 'bitbucket.org', 'development'), ('domain', 'domain_suffix', 'stackoverflow.com', 'development'),
    ('domain', 'domain_suffix', 'figma.com', 'design'), ('domain', 'domain_suffix', 'canva.com', 'design'),
    ('domain', 'domain_suffix', 'salesforce.com', 'crm_erp'), ('domain', 'domain_suffix', 'hubspot.com', 'crm_erp'),
    ('domain', 'domain_suffix', 'odoo.com', 'crm_erp'),
    ('domain', 'domain_suffix', 'drive.google.com', 'cloud_storage'), ('domain', 'domain_suffix', 'dropbox.com', 'cloud_storage'),
    ('domain', 'domain_suffix', 'onedrive.live.com', 'cloud_storage'), ('domain', 'domain_suffix', 'box.com', 'cloud_storage'),
    ('domain', 'domain_suffix', 'chatgpt.com', 'ai_platforms'), ('domain', 'domain_suffix', 'chat.openai.com', 'ai_platforms'),
    ('domain', 'domain_suffix', 'claude.ai', 'ai_platforms'), ('domain', 'domain_suffix', 'gemini.google.com', 'ai_platforms'),
    ('domain', 'domain_suffix', 'copilot.microsoft.com', 'ai_platforms'), ('domain', 'domain_suffix', 'perplexity.ai', 'ai_platforms'),
    ('domain', 'domain_suffix', 'linkedin.com', 'professional_networks'),
    ('domain', 'domain_suffix', 'youtube.com', 'entertainment'), ('domain', 'domain_suffix', 'netflix.com', 'entertainment'),
    ('domain', 'domain_suffix', 'twitch.tv', 'entertainment'),
    ('domain', 'domain_suffix', 'facebook.com', 'social_media'), ('domain', 'domain_suffix', 'instagram.com', 'social_media'),
    ('domain', 'domain_suffix', 'x.com', 'social_media'), ('domain', 'domain_suffix', 'twitter.com', 'social_media'),
    ('domain', 'domain_suffix', 'tiktok.com', 'social_media'), ('domain', 'domain_suffix', 'reddit.com', 'social_media'),
    ('domain', 'domain_suffix', 'amazon.com', 'shopping'), ('domain', 'domain_suffix', 'amazon.eg', 'shopping'),
    ('domain', 'domain_suffix', 'noon.com', 'shopping'), ('domain', 'domain_suffix', 'jumia.com.eg', 'shopping'),
    ('domain', 'domain_suffix', 'aliexpress.com', 'shopping'), ('domain', 'domain_suffix', 'ebay.com', 'shopping'),
    ('domain', 'domain_suffix', 'espn.com', 'sports'), ('domain', 'domain_suffix', 'kooora.com', 'sports'),
    ('domain', 'domain_suffix', 'yallakora.com', 'sports')
  ) AS v(kind, match_type, pattern, category)
  ON CONFLICT DO NOTHING;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.seed_activity_defaults(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_activity_defaults(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.companies_seed_activity_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.seed_activity_defaults(NEW.id);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.companies_seed_activity_defaults() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS companies_seed_activity_defaults ON public.companies;
CREATE TRIGGER companies_seed_activity_defaults AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.companies_seed_activity_defaults();

DO $$
DECLARE c uuid;
BEGIN
  FOR c IN SELECT id FROM public.companies ORDER BY id LOOP
    PERFORM public.seed_activity_defaults(c);
  END LOOP;
  -- Categories already used by existing rules.
  INSERT INTO public.activity_categories (company_id, key, label)
  SELECT DISTINCT r.company_id, lower(btrim(r.category)), left(initcap(replace(lower(btrim(r.category)), '_', ' ')), 64)
  FROM (SELECT company_id, category FROM public.classification_rules
        UNION ALL SELECT company_id, category FROM public.app_rules) r
  WHERE r.company_id IS NOT NULL AND lower(btrim(r.category)) ~ '^[a-z0-9][a-z0-9 _-]{0,63}$'
  ON CONFLICT (company_id, key) DO NOTHING;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Hourly rollups
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.activity_hourly (
  company_id     uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  hour           timestamptz NOT NULL CHECK (extract(epoch FROM hour) % 3600 = 0),
  device_id      text NOT NULL,
  username       text NOT NULL DEFAULT '',
  item_id        bigint NOT NULL REFERENCES public.activity_items(id) ON DELETE CASCADE,
  active_seconds integer NOT NULL DEFAULT 0 CHECK (active_seconds BETWEEN 0 AND 3600),
  idle_seconds   integer NOT NULL DEFAULT 0 CHECK (idle_seconds BETWEEN 0 AND 3600),
  PRIMARY KEY (company_id, hour, device_id, username, item_id)
);
CREATE INDEX IF NOT EXISTS activity_hourly_device_idx ON public.activity_hourly (company_id, device_id, hour);
CREATE INDEX IF NOT EXISTS activity_hourly_user_idx ON public.activity_hourly (company_id, username, hour);
CREATE INDEX IF NOT EXISTS activity_hourly_item_idx ON public.activity_hourly (item_id);
-- Read only through the RPCs below (they apply the department scope).
ALTER TABLE public.activity_hourly ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.activity_hourly FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.activity_rollup_state (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  watermark   timestamptz NOT NULL,
  last_run_at timestamptz,
  last_result jsonb
);
ALTER TABLE public.activity_rollup_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.activity_rollup_state FROM anon, authenticated;
-- First run covers the last 31 days; older history: rollup_activity_backfill().
INSERT INTO public.activity_rollup_state (id, watermark) VALUES (1, now() - interval '31 days')
ON CONFLICT (id) DO NOTHING;

-- Incremental job input: events by arrival time. State lookups: non-heartbeat events per device.
-- On large tables build these CONCURRENTLY by hand first (IF NOT EXISTS makes that safe).
CREATE INDEX IF NOT EXISTS events_created_at_idx ON public.events (created_at);
CREATE INDEX IF NOT EXISTS events_device_state_idx ON public.events (company_id, device_id, ts)
  WHERE type IN ('app_usage', 'web_activity', 'idle', 'lock', 'unlock', 'session');

-- Does a web event's browser belong to the foreground app? Unknown browser or app: assume yes.
CREATE OR REPLACE FUNCTION public.browser_matches_app(_browser text, _app text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE WHEN k IS NULL OR COALESCE(_app, '') = '' THEN true ELSE strpos(lower(_app), k) > 0 END
  FROM (SELECT (SELECT x FROM unnest(ARRAY['chromium', 'chrome', 'edge', 'firefox', 'opera', 'brave',
                                           'safari', 'vivaldi', 'yandex']) WITH ORDINALITY AS u(x, n)
                WHERE strpos(lower(COALESCE(_browser, '')), x) > 0 ORDER BY n LIMIT 1) AS k) s
$$;

-- Recompute the UTC hours [_from, _to) for one device (hour-aligned outwards, <= 31 days).
-- Time attribution (tasks/k1-foundation.md): app_usage starts a foreground segment and clears the
-- domain; web_activity page_visit sets the domain when its browser is the foreground app; idle
-- start is retroactive (ts - idle_seconds); lock = away, logout = off; heartbeats only split.
-- A segment ends at the next marker, at most 300 s later, and never after now().
CREATE OR REPLACE FUNCTION public.rollup_device_range(_company uuid, _device_id text, _from timestamptz, _to timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c_cap      constant int := 300;
  c_lookback constant int := 7 * 86400;
  v_now  bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
  v_from bigint;
  v_to   bigint;
  v_t0   bigint;
  v_app_ts bigint;
  v_app  text;
  v_domain text;
  v_browser text;
  v_state text;
  v_user text;
  v_rows int;
BEGIN
  IF _company IS NULL OR _device_id IS NULL OR _from IS NULL OR _to IS NULL THEN
    RAISE EXCEPTION 'company, device and range are required' USING ERRCODE = '22023';
  END IF;
  v_from := floor(extract(epoch FROM _from) / 3600)::bigint * 3600;
  v_to := ceil(extract(epoch FROM _to) / 3600)::bigint * 3600;
  IF v_to <= v_from THEN
    RETURN 0;
  END IF;
  IF v_to - v_from > 31 * 86400 THEN
    RAISE EXCEPTION 'Range must not exceed 31 days' USING ERRCODE = '22023';
  END IF;

  -- State at v_from, from the last state-carrying events before it (partial index, no heartbeats).
  SELECT e.ts, lower(f.app) INTO v_app_ts, v_app
  FROM public.events e CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
  WHERE e.company_id = _company AND e.device_id = _device_id AND e.type = 'app_usage'
    AND e.ts < v_from AND e.ts >= v_from - c_lookback
  ORDER BY e.ts DESC LIMIT 1;

  SELECT regexp_replace(f.domain, '^www\.', ''), e.data ->> 'browser' INTO v_domain, v_browser
  FROM public.events e CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
  WHERE e.company_id = _company AND e.device_id = _device_id AND e.type = 'web_activity'
    AND COALESCE(e.data ->> 'action', 'page_visit') = 'page_visit'
    AND e.ts < v_from AND e.ts >= COALESCE(v_app_ts, v_from - 3600)
  ORDER BY e.ts DESC LIMIT 1;

  SELECT CASE
           WHEN e.type = 'idle' AND e.data ->> 'state' = 'idle' THEN 'idle'
           WHEN e.type = 'lock' THEN 'away'
           WHEN e.type = 'session' AND e.data ->> 'action' = 'logout' THEN 'off'
           ELSE 'active' END
  INTO v_state
  FROM public.events e
  WHERE e.company_id = _company AND e.device_id = _device_id
    AND e.type IN ('app_usage', 'idle', 'lock', 'unlock', 'session')
    AND e.ts < v_from AND e.ts >= v_from - c_lookback
  ORDER BY e.ts DESC LIMIT 1;

  -- Presence carried into the range: the last event shortly before it.
  SELECT e.ts, NULLIF(lower(btrim(e.username)), '') INTO v_t0, v_user
  FROM public.events e
  WHERE e.company_id = _company AND e.device_id = _device_id
    AND e.ts < v_from AND e.ts >= v_from - c_cap
  ORDER BY e.ts DESC LIMIT 1;

  DELETE FROM public.activity_hourly h
  WHERE h.company_id = _company AND h.device_id = _device_id
    AND h.hour >= to_timestamp(v_from) AND h.hour < to_timestamp(v_to);

  WITH markers AS (
    SELECT m.*, row_number() OVER (ORDER BY m.t, m.seq, m.eid) AS ord
    FROM (
      SELECT v_t0 AS t, 0 AS seq, NULL::uuid AS eid,
             COALESCE(v_app, '') AS set_app, COALESCE(v_domain, '') AS set_domain, v_browser AS set_browser,
             COALESCE(v_state, 'active') AS set_state, v_user AS uname
      WHERE v_t0 IS NOT NULL
      UNION ALL
      SELECT CASE WHEN e.type = 'idle' AND e.data ->> 'state' = 'idle'
                  THEN e.ts - LEAST(COALESCE(public.jsonb_seconds(e.data, 'idle_seconds'), 0), 3600)
                  ELSE e.ts END,
             -- Same-second ties: app switch first (it clears the domain), heartbeats last.
             CASE e.type WHEN 'app_usage' THEN 1 WHEN 'heartbeat' THEN 3 ELSE 2 END, e.id,
             CASE WHEN e.type = 'app_usage' THEN COALESCE(lower(f.app), '') END,
             CASE WHEN e.type = 'app_usage' THEN ''
                  WHEN e.type = 'web_activity' AND COALESCE(e.data ->> 'action', 'page_visit') = 'page_visit'
                  THEN COALESCE(regexp_replace(f.domain, '^www\.', ''), '') END,
             CASE WHEN e.type = 'web_activity' AND COALESCE(e.data ->> 'action', 'page_visit') = 'page_visit'
                  THEN COALESCE(e.data ->> 'browser', '') END,
             CASE WHEN e.type = 'app_usage' THEN 'active'
                  WHEN e.type = 'idle' THEN CASE WHEN e.data ->> 'state' = 'idle' THEN 'idle' ELSE 'active' END
                  WHEN e.type = 'lock' THEN 'away'
                  WHEN e.type = 'unlock' THEN 'active'
                  WHEN e.type = 'session' AND e.data ->> 'action' = 'logout' THEN 'off'
                  WHEN e.type = 'session' AND e.data ->> 'action' = 'login' THEN 'active' END,
             NULLIF(lower(btrim(e.username)), '')
      FROM public.events e CROSS JOIN LATERAL public.activity_fields(e.type, e.data) f
      WHERE e.company_id = _company AND e.device_id = _device_id
        AND e.ts >= v_from - c_cap AND e.ts < v_to + 3600 AND e.ts <= v_now + 300
        AND e.type IN ('app_usage', 'web_activity', 'idle', 'lock', 'unlock', 'session', 'heartbeat')
    ) m
  ),
  grouped AS (
    SELECT mk.*,
           count(mk.set_app) OVER w AS g_app, count(mk.set_domain) OVER w AS g_dom,
           count(mk.set_state) OVER w AS g_state, count(mk.uname) OVER w AS g_user,
           lead(mk.t) OVER (ORDER BY mk.ord) AS next_t
    FROM markers mk
    WINDOW w AS (ORDER BY mk.ord ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
  ),
  carried AS (
    SELECT g.t, g.next_t,
           first_value(g.set_app) OVER (PARTITION BY g.g_app ORDER BY g.ord) AS app,
           first_value(g.set_domain) OVER (PARTITION BY g.g_dom ORDER BY g.ord) AS domain,
           first_value(g.set_browser) OVER (PARTITION BY g.g_dom ORDER BY g.ord) AS browser,
           first_value(g.set_state) OVER (PARTITION BY g.g_state ORDER BY g.ord) AS state,
           first_value(g.uname) OVER (PARTITION BY g.g_user ORDER BY g.ord) AS uname
    FROM grouped g
  ),
  seg AS (
    SELECT GREATEST(c.t, v_from) AS s,
           LEAST(COALESCE(c.next_t, v_now), c.t + c_cap, v_now, v_to) AS e,
           COALESCE(c.app, '') AS app,
           CASE WHEN public.browser_matches_app(c.browser, c.app) THEN COALESCE(c.domain, '') ELSE '' END AS domain,
           COALESCE(c.state, 'active') AS state,
           COALESCE(c.uname, '') AS uname
    FROM carried c
  ),
  pieces AS (
    SELECT h AS hour_s, s2.app, s2.domain, s2.state, s2.uname,
           LEAST(s2.e, h + 3600) - GREATEST(s2.s, h) AS secs
    FROM seg s2
    CROSS JOIN LATERAL generate_series((s2.s / 3600) * 3600, ((s2.e - 1) / 3600) * 3600, 3600) AS h
    WHERE s2.e > s2.s AND s2.state IN ('active', 'idle')
  ),
  agg AS (
    SELECT p.hour_s, p.uname, left(p.app, 256) AS app, left(p.domain, 256) AS domain,
           COALESCE(sum(p.secs) FILTER (WHERE p.state = 'active'), 0)::int AS active,
           COALESCE(sum(p.secs) FILTER (WHERE p.state = 'idle'), 0)::int AS idle
    FROM pieces p
    WHERE p.secs > 0
    GROUP BY 1, 2, 3, 4
  ),
  existing AS (
    SELECT i.id, i.app, i.domain FROM public.activity_items i
    WHERE i.company_id = _company AND (i.app, i.domain) IN (SELECT a.app, a.domain FROM agg a)
  ),
  created AS (
    -- Only the rollup job writes items, under its advisory lock, so no row is missed here.
    INSERT INTO public.activity_items (company_id, app, domain, category)
    SELECT _company, n.app, n.domain, public.item_category(_company, NULLIF(n.app, ''), NULLIF(n.domain, ''))
    FROM (SELECT DISTINCT a.app, a.domain FROM agg a
          WHERE NOT EXISTS (SELECT 1 FROM existing x WHERE x.app = a.app AND x.domain = a.domain)) n
    ON CONFLICT (company_id, app, domain) DO NOTHING
    RETURNING id, app, domain
  ),
  ids AS (
    SELECT * FROM existing UNION ALL SELECT * FROM created
  )
  INSERT INTO public.activity_hourly (company_id, hour, device_id, username, item_id, active_seconds, idle_seconds)
  SELECT _company, to_timestamp(a.hour_s), _device_id, a.uname, ids.id, a.active, a.idle
  FROM agg a JOIN ids ON ids.app = a.app AND ids.domain = a.domain;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.rollup_device_range(uuid, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rollup_device_range(uuid, text, timestamptz, timestamptz) TO service_role;

-- Incremental job (pg_cron, every 5 minutes): devices with events that arrived since the last
-- watermark (2-minute overlap; recomputation is idempotent) get their touched hours recomputed,
-- including the hour before (an event can end an earlier segment or start a retroactive idle).
CREATE OR REPLACE FUNCTION public.run_activity_rollups()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wm      timestamptz;
  v_new     timestamptz := now() - interval '1 minute';
  v_now_h   bigint := (floor(extract(epoch FROM now()))::bigint / 3600) * 3600;
  r         record;
  v_from    bigint;
  v_to      bigint;
  v_devices int := 0;
  v_rows    int := 0;
  v_clamped int := 0;
  v_errors  text[] := '{}';
  v_result  jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('activity_rollup', 0)) THEN
    RETURN jsonb_build_object('skipped', 'another rollup is running');
  END IF;
  SELECT s.watermark INTO v_wm FROM public.activity_rollup_state s WHERE s.id = 1 FOR UPDATE;
  IF v_wm IS NULL THEN
    v_wm := now() - interval '31 days';
    INSERT INTO public.activity_rollup_state (id, watermark) VALUES (1, v_wm) ON CONFLICT (id) DO NOTHING;
  END IF;
  IF v_new <= v_wm THEN
    RETURN jsonb_build_object('skipped', 'nothing new');
  END IF;

  FOR r IN
    SELECT e.company_id, e.device_id, min(e.ts) AS min_ts, max(e.ts) AS max_ts
    FROM public.events e
    WHERE e.created_at > v_wm - interval '2 minutes' AND e.created_at <= v_new
      AND e.company_id IS NOT NULL
      AND e.type IN ('app_usage', 'web_activity', 'idle', 'lock', 'unlock', 'session', 'heartbeat')
    GROUP BY e.company_id, e.device_id
    ORDER BY e.company_id, e.device_id
  LOOP
    v_to := LEAST((r.max_ts / 3600 + 2) * 3600, v_now_h + 3600);
    v_from := GREATEST((r.min_ts / 3600 - 1) * 3600, v_to - 31 * 86400);
    IF v_from > (r.min_ts / 3600 - 1) * 3600 THEN
      v_clamped := v_clamped + 1;
    END IF;
    CONTINUE WHEN v_to <= v_from;
    BEGIN
      v_rows := v_rows + public.rollup_device_range(r.company_id, r.device_id, to_timestamp(v_from), to_timestamp(v_to));
      v_devices := v_devices + 1;
    EXCEPTION WHEN OTHERS THEN
      -- One bad device must not block the others; recorded and visible in the job result.
      v_errors := v_errors || left(format('%s/%s: %s', r.company_id, r.device_id, SQLERRM), 300);
      RAISE WARNING 'activity rollup failed for device %: %', r.device_id, SQLERRM;
    END;
  END LOOP;

  v_result := jsonb_build_object('devices', v_devices, 'rows', v_rows, 'clamped_ranges', v_clamped,
                                 'errors', to_jsonb(v_errors), 'watermark', v_new);
  UPDATE public.activity_rollup_state SET watermark = v_new, last_run_at = now(), last_result = v_result WHERE id = 1;
  RETURN v_result;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.run_activity_rollups() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_activity_rollups() TO service_role;

-- Rebuild a company's rollups for an explicit range (older history, or after fixing data).
-- Waits for the incremental job instead of skipping. Range <= 366 days, in 7-day chunks.
CREATE OR REPLACE FUNCTION public.rollup_activity_backfill(_company uuid, _from timestamptz, _to timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dev   text;
  v_start timestamptz;
  v_end   timestamptz;
  v_rows  int := 0;
  v_devices int := 0;
BEGIN
  IF _company IS NULL OR _from IS NULL OR _to IS NULL OR _to <= _from THEN
    RAISE EXCEPTION 'company and a valid range are required' USING ERRCODE = '22023';
  END IF;
  IF _to - _from > interval '366 days' THEN
    RAISE EXCEPTION 'Range must not exceed 366 days' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('activity_rollup', 0));
  FOR v_dev IN
    SELECT DISTINCT e.device_id FROM public.events e
    WHERE e.company_id = _company
      AND e.ts >= floor(extract(epoch FROM _from))::bigint AND e.ts < ceil(extract(epoch FROM _to))::bigint
    ORDER BY 1
  LOOP
    v_devices := v_devices + 1;
    v_start := _from;
    WHILE v_start < _to LOOP
      v_end := LEAST(v_start + interval '7 days', _to);
      v_rows := v_rows + public.rollup_device_range(_company, v_dev, v_start, v_end);
      v_start := v_end;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('devices', v_devices, 'rows', v_rows);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.rollup_activity_backfill(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rollup_activity_backfill(uuid, timestamptz, timestamptz) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('activity-rollup', '*/5 * * * *', 'SELECT public.run_activity_rollups()');
  ELSE
    RAISE WARNING 'pg_cron is not installed: schedule SELECT public.run_activity_rollups() every 5 minutes another way';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Retention for rollups (data type activity_rollups, default 400 days).
-- ---------------------------------------------------------------------------
ALTER TABLE public.retention_policies DROP CONSTRAINT IF EXISTS retention_policies_data_type_check;
ALTER TABLE public.retention_policies ADD CONSTRAINT retention_policies_data_type_check
  CHECK (data_type IN ('events', 'screenshots', 'usb_events', 'alerts', 'sessions', 'audit_events', 'activity_rollups'));

CREATE OR REPLACE FUNCTION public.retention_days_for(_company uuid, _data_type text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT r.retention_days FROM public.retention_policies r WHERE r.company_id = _company AND r.data_type = _data_type),
    CASE _data_type
      WHEN 'events' THEN 180 WHEN 'screenshots' THEN 30 WHEN 'usb_events' THEN 365
      WHEN 'alerts' THEN 365 WHEN 'sessions' THEN 365 WHEN 'audit_events' THEN 730
      WHEN 'activity_rollups' THEN 400
    END)
$$;

CREATE OR REPLACE FUNCTION public.purge_expired_rows(_data_type text, _batch integer DEFAULT 5000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_batch   int := LEAST(GREATEST(COALESCE(_batch, 5000), 1), 50000);
  v_total   int := 0;
  v_n       int;
  v_company uuid;
  v_cutoff  timestamptz;
BEGIN
  IF _data_type NOT IN ('events', 'usb_events', 'alerts', 'sessions', 'audit_events', 'activity_rollups') THEN
    RAISE EXCEPTION 'Unknown data type %', _data_type USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('monisys.retention', 'on', true);
  IF _data_type = 'audit_events' THEN
    PERFORM set_config('monisys.audit_purge', 'on', true);
  END IF;
  FOR v_company IN SELECT c.id FROM public.companies c ORDER BY c.id LOOP
    v_cutoff := now() - make_interval(days => public.retention_days_for(v_company, _data_type));
    IF _data_type IN ('events', 'usb_events', 'alerts') THEN
      EXECUTE format('DELETE FROM public.%1$I WHERE id IN (SELECT id FROM public.%1$I
                      WHERE company_id = $1 AND ts < $2 ORDER BY ts LIMIT $3)', _data_type)
        USING v_company, floor(extract(epoch FROM v_cutoff))::bigint, v_batch - v_total;
    ELSIF _data_type = 'sessions' THEN
      DELETE FROM public.sessions WHERE id IN (
        SELECT s.id FROM public.sessions s
        WHERE s.company_id = v_company AND s.status NOT IN ('active', 'idle') AND s.login_time < v_cutoff
        ORDER BY s.login_time LIMIT v_batch - v_total);
    ELSIF _data_type = 'activity_rollups' THEN
      DELETE FROM public.activity_hourly WHERE ctid = ANY (ARRAY(
        SELECT h.ctid FROM public.activity_hourly h
        WHERE h.company_id = v_company AND h.hour < v_cutoff
        ORDER BY h.hour LIMIT v_batch - v_total));
    ELSE
      DELETE FROM public.audit_events WHERE id IN (
        SELECT a.id FROM public.audit_events a
        WHERE a.company_id = v_company AND a.occurred_at < v_cutoff
        ORDER BY a.id LIMIT v_batch - v_total);
    END IF;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
    EXIT WHEN v_total >= v_batch;
  END LOOP;
  PERFORM set_config('monisys.audit_purge', 'off', true);
  PERFORM set_config('monisys.retention', 'off', true);
  RETURN v_total;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.purge_expired_rows(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_rows(text, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Read API
-- ---------------------------------------------------------------------------
-- Common gate for analytics RPCs: approved member of a licensed company with a non-empty scope.
CREATE OR REPLACE FUNCTION public.analytics_gate()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_scope uuid[];
BEGIN
  IF auth.uid() IS NULL OR v_company IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = auth.uid() AND p.status = 'approved') THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT public.current_user_license_valid() THEN
    RAISE EXCEPTION 'License inactive' USING ERRCODE = '42501';
  END IF;
  v_scope := public.activity_scope_departments();
  IF v_scope IS NOT NULL AND cardinality(v_scope) = 0 THEN
    RAISE EXCEPTION 'Your role does not include activity analytics' USING ERRCODE = '42501';
  END IF;
  RETURN v_company;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.analytics_gate() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.analytics_gate() TO authenticated;

-- Totals per employee (bound identities) and per unbound identity, for [_from, _to) in whole UTC
-- hours. Ratings: department override, else category rating, else undefined. Idle is not rated.
CREATE OR REPLACE FUNCTION public.employee_activity_totals(_from timestamptz, _to timestamptz)
RETURNS TABLE (
  employee_id uuid, employee_name text, department_id uuid,
  username text, device_id text,
  active_seconds bigint, idle_seconds bigint,
  productive_seconds bigint, neutral_seconds bigint, unproductive_seconds bigint, undefined_seconds bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_company uuid := public.analytics_gate();
  v_scope uuid[] := public.activity_scope_departments();
BEGIN
  IF _from IS NULL OR _to IS NULL OR _to <= _from THEN
    RAISE EXCEPTION 'A valid time range is required' USING ERRCODE = '22023';
  END IF;
  IF _to - _from > interval '366 days' THEN
    RAISE EXCEPTION 'Time range must not exceed 366 days' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH h AS (
    SELECT h.device_id, h.username, h.active_seconds, h.idle_seconds, i.category,
           COALESCE(iu.employee_id, idv.employee_id) AS emp
    FROM public.activity_hourly h
    JOIN public.activity_items i ON i.id = h.item_id
    LEFT JOIN public.employee_identities iu
      ON iu.company_id = v_company AND iu.kind = 'username' AND iu.value = h.username AND h.username <> ''
    LEFT JOIN public.employee_identities idv
      ON idv.company_id = v_company AND idv.kind = 'device' AND idv.value = lower(h.device_id)
    WHERE h.company_id = v_company
      AND h.hour >= to_timestamp(floor(extract(epoch FROM _from) / 3600) * 3600) AND h.hour < _to
  ), rated AS (
    SELECT h.*, e.full_name, e.department_id AS dept, COALESCE(dr.rating, ac.rating) AS rating
    FROM h
    LEFT JOIN public.employees e ON e.id = h.emp
    LEFT JOIN public.department_category_ratings dr ON dr.department_id = e.department_id AND dr.category_key = h.category
    LEFT JOIN public.activity_categories ac ON ac.company_id = v_company AND ac.key = h.category
    WHERE v_scope IS NULL OR e.department_id = ANY (v_scope)
  )
  SELECT r.emp, max(r.full_name), max(r.dept::text)::uuid,
         CASE WHEN r.emp IS NULL THEN r.username END,
         CASE WHEN r.emp IS NULL THEN r.device_id END,
         sum(r.active_seconds)::bigint, sum(r.idle_seconds)::bigint,
         COALESCE(sum(r.active_seconds) FILTER (WHERE r.rating = 'productive'), 0)::bigint,
         COALESCE(sum(r.active_seconds) FILTER (WHERE r.rating = 'neutral'), 0)::bigint,
         COALESCE(sum(r.active_seconds) FILTER (WHERE r.rating = 'unproductive'), 0)::bigint,
         COALESCE(sum(r.active_seconds) FILTER (WHERE r.rating IS NULL), 0)::bigint
  FROM rated r
  GROUP BY r.emp, CASE WHEN r.emp IS NULL THEN r.username END, CASE WHEN r.emp IS NULL THEN r.device_id END
  ORDER BY 6 DESC
  LIMIT 5000;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.employee_activity_totals(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.employee_activity_totals(timestamptz, timestamptz) TO authenticated;

-- Agent identities (usernames, and devices that never reported a username) with no employee.
CREATE OR REPLACE FUNCTION public.list_unbound_identities(_days integer DEFAULT 30)
RETURNS TABLE (kind text, value text, device_ids text[], active_seconds bigint, last_seen timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_company uuid := public.analytics_gate();
  v_since timestamptz := now() - make_interval(days => LEAST(GREATEST(COALESCE(_days, 30), 1), 366));
BEGIN
  IF NOT public.has_any_role(ARRAY['admin', 'analyst']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH seen AS (
    SELECT h.username AS u, h.device_id AS d, h.active_seconds AS a, h.hour + interval '1 hour' AS ls
    FROM public.activity_hourly h WHERE h.company_id = v_company AND h.hour >= v_since
    UNION ALL
    SELECT COALESCE(lower(btrim(dv.username)), ''), dv.device_id, 0, dv.last_seen
    FROM public.devices dv WHERE dv.company_id = v_company AND dv.last_seen >= v_since
  ), unbound AS (
    SELECT s.* FROM seen s
    WHERE NOT EXISTS (SELECT 1 FROM public.employee_identities i
                      WHERE i.company_id = v_company AND i.kind = 'username' AND i.value = s.u AND s.u <> '')
      AND NOT EXISTS (SELECT 1 FROM public.employee_identities i
                      WHERE i.company_id = v_company AND i.kind = 'device' AND i.value = lower(s.d))
  )
  SELECT CASE WHEN u.u <> '' THEN 'username' ELSE 'device' END,
         CASE WHEN u.u <> '' THEN u.u ELSE lower(u.d) END,
         array_agg(DISTINCT u.d ORDER BY u.d),
         sum(u.a)::bigint, max(u.ls)
  FROM unbound u
  GROUP BY 1, 2
  ORDER BY 5 DESC NULLS LAST
  LIMIT 1000;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.list_unbound_identities(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_unbound_identities(integer) TO authenticated;

-- Create one employee per unbound username (name = the part after a DOMAIN\ prefix) and bind it.
-- Admin only; at most 500 per call; already-bound usernames are skipped. Returns rows created.
CREATE OR REPLACE FUNCTION public.create_employees_from_identities(_usernames text[], _department_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid := public.get_user_company_id(auth.uid());
  v_user text;
  v_emp uuid;
  v_n int := 0;
BEGIN
  IF v_company IS NULL OR NOT public.has_any_role(ARRAY['admin']::public.app_role[]) THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(cardinality(_usernames), 0) = 0 THEN
    RETURN 0;
  END IF;
  IF cardinality(_usernames) > 500 THEN
    RAISE EXCEPTION 'At most 500 usernames per call' USING ERRCODE = '22023';
  END IF;
  IF _department_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.departments d WHERE d.id = _department_id AND d.company_id = v_company) THEN
    RAISE EXCEPTION 'Department must belong to your company' USING ERRCODE = '22023';
  END IF;
  FOR v_user IN
    SELECT DISTINCT lower(btrim(x)) FROM unnest(_usernames) x
    WHERE x IS NOT NULL AND length(btrim(x)) BETWEEN 1 AND 256
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.employee_identities i
                          WHERE i.company_id = v_company AND i.kind = 'username' AND i.value = v_user);
    INSERT INTO public.employees (company_id, full_name, department_id)
    VALUES (v_company, left(COALESCE(NULLIF(regexp_replace(v_user, '^.*\\', ''), ''), v_user), 128), _department_id)
    RETURNING id INTO v_emp;
    INSERT INTO public.employee_identities (company_id, employee_id, kind, value)
    VALUES (v_company, v_emp, 'username', v_user);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.create_employees_from_identities(text[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_employees_from_identities(text[], uuid) TO authenticated;

-- Rollup freshness for the console (no tenant data).
CREATE OR REPLACE FUNCTION public.activity_rollup_status()
RETURNS TABLE (watermark timestamptz, last_run_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.watermark, s.last_run_at FROM public.activity_rollup_state s WHERE s.id = 1 AND auth.uid() IS NOT NULL
$$;
REVOKE EXECUTE ON FUNCTION public.activity_rollup_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activity_rollup_status() TO authenticated;
