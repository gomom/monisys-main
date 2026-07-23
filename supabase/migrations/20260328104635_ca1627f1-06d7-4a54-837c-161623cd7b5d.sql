
CREATE OR REPLACE FUNCTION public.cleanup_stale_sessions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  affected integer;
BEGIN
  UPDATE sessions
  SET status = 'logged_out',
      logout_time = last_activity
  WHERE status IN ('active', 'idle')
    AND last_activity < now() - interval '90 seconds';
  
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;
