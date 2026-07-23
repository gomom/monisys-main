
CREATE OR REPLACE FUNCTION public.cleanup_stale_sessions()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  affected integer;
BEGIN
  -- Only mark stale active sessions as idle, never terminate them
  UPDATE sessions
  SET status = 'idle'
  WHERE status = 'active'
    AND last_activity < now() - interval '90 seconds';
  
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$function$;
