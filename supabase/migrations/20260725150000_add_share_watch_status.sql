-- The dynamic share-watching mechanism (20260725140000_add_monitored_shares.sql)
-- already handles a bad path gracefully agent-side (logs and retries instead of
-- crashing), but that failure was completely invisible anywhere in the UI —
-- an admin editing a share's path to something too large/unreachable had no
-- way to know it silently stopped being watched short of reading agent.log
-- directly. Agents now report their per-share watch outcome back on every
-- send_events() call; agent-ingest upserts it here.
ALTER TABLE public.monitored_shares
  ADD COLUMN last_watch_status TEXT CHECK (last_watch_status IN ('pending', 'watching', 'error')),
  ADD COLUMN last_watch_error TEXT,
  ADD COLUMN last_reported_by TEXT,
  ADD COLUMN last_reported_at TIMESTAMPTZ;
