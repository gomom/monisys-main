
CREATE OR REPLACE FUNCTION public.cleanup_stale_sessions()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  affected integer;
BEGIN
  -- Mark sessions as idle only if BOTH the session's last_activity AND
  -- the device's last_seen are stale (>90s ago).  This prevents marking
  -- a session idle when the device is still sending heartbeats.
  UPDATE sessions s
  SET status = 'idle'
  WHERE s.status = 'active'
    AND s.last_activity < now() - interval '90 seconds'
    AND NOT EXISTS (
      SELECT 1 FROM devices d
      WHERE d.device_id = s.device_id
        AND d.last_seen > now() - interval '90 seconds'
    );

  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$function$;
