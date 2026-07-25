-- Storage Monitoring module: lets an admin centrally configure which network
-- shares/UNC paths each agent should recursively watch, instead of every path
-- change requiring a hand-edit of that machine's config.json + a restart.
-- Agents poll `?action=get_watch_paths` on agent-ingest (mirrors the existing
-- `?action=get_blocklist` USB-blocklist-fetch pattern) and add/remove
-- watchdog watches at runtime as shares are added, enabled/disabled, or
-- reassigned — no local config file edit or restart needed.
CREATE TABLE public.monitored_shares (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  -- Entered exactly as the agent(s) assigned to this share should pass it to
  -- their local file watcher — a Windows UNC path (\\server\share) and the
  -- local mount point a Linux/macOS agent already has that same share mounted
  -- at (e.g. /mnt/share/anas) are different strings for the same network
  -- location, so a share meant for mixed-OS agents needs one row per OS-side
  -- path, scoped via target_device_ids.
  path TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  -- Informational/reserved: recursive watching is event-driven (inotify/
  -- FSEvents/ReadDirectoryChangesW), not polling-based, so this isn't wired
  -- to any actual re-scan yet. Kept for a future baseline-rescan fallback.
  scan_interval_seconds INTEGER,
  -- Empty = applies to every device in the company; non-empty = only those
  -- device_ids. Same convention as usb_blocked_devices.target_device_ids.
  target_device_ids TEXT[] NOT NULL DEFAULT '{}',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT monitored_shares_scan_interval_check CHECK (scan_interval_seconds IS NULL OR scan_interval_seconds BETWEEN 30 AND 86400)
);

ALTER TABLE public.monitored_shares ENABLE ROW LEVEL SECURITY;
CREATE INDEX idx_monitored_shares_company_id ON public.monitored_shares(company_id);

CREATE TRIGGER update_monitored_shares_updated_at
  BEFORE UPDATE ON public.monitored_shares
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE POLICY "Company members can view monitored shares"
  ON public.monitored_shares FOR SELECT
  TO authenticated
  USING (company_id = public.get_user_company_id(auth.uid()));

CREATE POLICY "Admins and managers can insert monitored shares"
  ON public.monitored_shares FOR INSERT
  TO authenticated
  WITH CHECK (
    company_id = public.get_user_company_id(auth.uid())
    AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
  );

CREATE POLICY "Admins and managers can update monitored shares"
  ON public.monitored_shares FOR UPDATE
  TO authenticated
  USING (
    company_id = public.get_user_company_id(auth.uid())
    AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
  )
  WITH CHECK (
    company_id = public.get_user_company_id(auth.uid())
    AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role))
  );

CREATE POLICY "Admins can delete monitored shares"
  ON public.monitored_shares FOR DELETE
  TO authenticated
  USING (
    company_id = public.get_user_company_id(auth.uid())
    AND has_role(auth.uid(), 'admin'::app_role)
  );

-- Explicit grants alongside the RLS policies above — learned the hard way
-- (see "RLS policies don't imply the base GRANT" in CLAUDE.md) that RLS does
-- nothing without a matching table-level GRANT for the role.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.monitored_shares TO authenticated;
GRANT ALL ON public.monitored_shares TO service_role;
