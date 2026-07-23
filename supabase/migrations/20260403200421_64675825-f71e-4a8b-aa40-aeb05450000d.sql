CREATE OR REPLACE FUNCTION public.cleanup_stale_sessions()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  affected integer := 0;
  ended_count integer;
  idled_count integer;
  reactivated_count integer;
  offline_devices_count integer;
BEGIN
  UPDATE sessions s SET status = 'active'
  WHERE s.status = 'idle' AND s.logout_time IS NULL
    AND EXISTS (SELECT 1 FROM devices d WHERE d.device_id = s.device_id AND d.last_seen > now() - interval '90 seconds');
  GET DIAGNOSTICS reactivated_count = ROW_COUNT;

  UPDATE sessions s SET status = 'logged_out', logout_time = COALESCE(s.last_activity, now())
  WHERE s.status IN ('active', 'idle') AND s.logout_time IS NULL
    AND s.last_activity < now() - interval '5 minutes'
    AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.device_id = s.device_id AND d.last_seen > now() - interval '5 minutes');
  GET DIAGNOSTICS ended_count = ROW_COUNT;

  UPDATE sessions s SET status = 'idle'
  WHERE s.status = 'active' AND s.last_activity < now() - interval '90 seconds'
    AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.device_id = s.device_id AND d.last_seen > now() - interval '90 seconds');
  GET DIAGNOSTICS idled_count = ROW_COUNT;

  UPDATE devices SET status = 'offline'
  WHERE status = 'online' AND last_seen < now() - interval '5 minutes';
  GET DIAGNOSTICS offline_devices_count = ROW_COUNT;

  affected := reactivated_count + ended_count + idled_count + offline_devices_count;
  RETURN affected;
END;
$function$;