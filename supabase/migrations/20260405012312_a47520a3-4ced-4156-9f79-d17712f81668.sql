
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
  -- Reactivate idle sessions if device has recent heartbeat (within 90s)
  UPDATE sessions s SET status = 'active'
  WHERE s.status = 'idle' AND s.logout_time IS NULL
    AND EXISTS (SELECT 1 FROM devices d WHERE d.device_id = s.device_id AND d.last_seen > now() - interval '90 seconds');
  GET DIAGNOSTICS reactivated_count = ROW_COUNT;

  -- End sessions with no activity for 5 minutes AND no device heartbeat
  -- Use last_activity as the logout time for accuracy (not now())
  UPDATE sessions s SET status = 'logged_out', logout_time = COALESCE(s.last_activity, now())
  WHERE s.status IN ('active', 'idle') AND s.logout_time IS NULL
    AND s.last_activity < now() - interval '5 minutes'
    AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.device_id = s.device_id AND d.last_seen > now() - interval '5 minutes');
  GET DIAGNOSTICS ended_count = ROW_COUNT;

  -- Transition active sessions to idle if no activity for 90s and no recent device heartbeat
  UPDATE sessions s SET status = 'idle'
  WHERE s.status = 'active' AND s.last_activity < now() - interval '90 seconds'
    AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.device_id = s.device_id AND d.last_seen > now() - interval '90 seconds');
  GET DIAGNOSTICS idled_count = ROW_COUNT;

  -- Also accumulate idle time for sessions that transitioned to idle
  -- Add the seconds since last_activity as idle time
  UPDATE sessions s SET idle_time_seconds = COALESCE(s.idle_time_seconds, 0) + 
    GREATEST(0, EXTRACT(EPOCH FROM (now() - s.last_activity))::integer)
  WHERE s.status = 'idle' AND s.logout_time IS NULL
    AND s.last_activity < now() - interval '90 seconds';

  -- Mark devices offline if no heartbeat for 5 minutes
  UPDATE devices SET status = 'offline'
  WHERE status = 'online' AND last_seen < now() - interval '5 minutes';
  GET DIAGNOSTICS offline_devices_count = ROW_COUNT;

  affected := reactivated_count + ended_count + idled_count + offline_devices_count;
  RETURN affected;
END;
$function$;
