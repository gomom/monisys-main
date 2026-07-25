-- Settings page redesign: the settings table already existed with reasonable
-- columns (blacklisted_apps, screenshot_interval, data_retention_days,
-- alert_rules) but the frontend never actually read/wrote them — every field
-- on the Settings page was local useState with hardcoded defaults, and
-- `authenticated` never had a table-level GRANT on `settings` (RLS policies
-- existed but do nothing without the base GRANT — same bug class fixed for
-- `devices` in 20260723140000_add_device_registration.sql).

-- New columns backing the now-functional Screenshot Capture and Idle Alert
-- controls.
ALTER TABLE public.settings
  ADD COLUMN screenshot_capture_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN idle_alert_threshold_minutes INTEGER NOT NULL DEFAULT 30;

-- Defense-in-depth range validation to match what the UI enforces client-side.
ALTER TABLE public.settings
  ADD CONSTRAINT settings_screenshot_interval_check CHECK (screenshot_interval BETWEEN 30 AND 3600),
  ADD CONSTRAINT settings_data_retention_days_check CHECK (data_retention_days BETWEEN 1 AND 730),
  ADD CONSTRAINT settings_idle_alert_threshold_check CHECK (idle_alert_threshold_minutes BETWEEN 1 AND 1440);

-- alert_rules now has a defined shape agent-ingest actually reads:
-- {"usb": bool, "idle": bool, "blacklist": bool, "bulk_file": bool}
ALTER TABLE public.settings
  ALTER COLUMN alert_rules SET DEFAULT '{"usb": true, "idle": true, "blacklist": true, "bulk_file": true}'::jsonb;

UPDATE public.settings
SET alert_rules = '{"usb": true, "idle": true, "blacklist": true, "bulk_file": true}'::jsonb
WHERE alert_rules IS NULL OR alert_rules = '{}'::jsonb;

-- authenticated was never granted anything on `settings` beyond REFERENCES/
-- TRIGGER/TRUNCATE — the existing "Company members can view settings" /
-- "Admins can manage settings" RLS policies have never actually worked.
-- No DELETE: nothing in the product deletes a settings row.
GRANT SELECT, INSERT, UPDATE ON public.settings TO authenticated;

-- Every company should have a settings row to read defaults from; backfill
-- existing companies that predate this table/RLS fix.
INSERT INTO public.settings (company_id)
SELECT c.id FROM public.companies c
WHERE NOT EXISTS (SELECT 1 FROM public.settings s WHERE s.company_id = c.id);

-- setup_company now also creates a default settings row so future companies
-- don't rely on the Settings page's save path to create one on first visit.
CREATE OR REPLACE FUNCTION public.setup_company(_user_id uuid, _company_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _company_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM profiles WHERE user_id = _user_id AND company_id IS NOT NULL) THEN
    RAISE EXCEPTION 'User already belongs to a company';
  END IF;

  INSERT INTO companies (name) VALUES (_company_name) RETURNING id INTO _company_id;
  UPDATE profiles SET company_id = _company_id WHERE user_id = _user_id;

  DELETE FROM user_roles WHERE user_id = _user_id;
  INSERT INTO user_roles (user_id, role, company_id) VALUES (_user_id, 'admin', _company_id);

  INSERT INTO settings (company_id) VALUES (_company_id) ON CONFLICT (company_id) DO NOTHING;

  RETURN _company_id;
END;
$$;
