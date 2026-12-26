-- A session ends when its device was last active, not when somebody closes it.
-- agent-ingest closes a device's old sessions when the device reconnects, and the console's "end
-- session" does so by hand. Both write the current time, so a PC that was off for 12 days got a
-- 12-day session, and with it wrong hours in Sessions, Productivity Analysis and the exports.
-- The rule belongs here: it holds for every writer, including edge functions already deployed.
-- Forward-only, safe to re-run.

-- Do not queue behind a long transaction and block agents; fail and be run again instead.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.end_session_at_last_activity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- GREATEST skips a missing last_activity; login_time is never null, so a session is never negative.
  NEW.logout_time := LEAST(NEW.logout_time, GREATEST(NEW.last_activity, NEW.login_time));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.end_session_at_last_activity() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS end_session_at_last_activity ON public.sessions;
CREATE TRIGGER end_session_at_last_activity
  BEFORE INSERT OR UPDATE OF logout_time ON public.sessions
  FOR EACH ROW WHEN (NEW.logout_time IS NOT NULL)
  EXECUTE FUNCTION public.end_session_at_last_activity();

-- Sessions closed before this rule. last_activity was stored all along, so nothing is guessed.
UPDATE public.sessions
SET logout_time = GREATEST(last_activity, login_time)
WHERE logout_time > GREATEST(last_activity, login_time);
