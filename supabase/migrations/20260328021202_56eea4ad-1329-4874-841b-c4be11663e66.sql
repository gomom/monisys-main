-- Normalize existing event types: app → app_usage, web → web_activity
UPDATE events SET type = 'app_usage' WHERE type = 'app';
UPDATE events SET type = 'web_activity' WHERE type = 'web';

-- Backfill usb_events names from events table raw data
UPDATE usb_events ue
SET usb_device_name = COALESCE(
  (SELECT e.data->>'name' 
   FROM events e 
   WHERE e.type = 'usb' 
     AND e.device_id = ue.device_id 
     AND e.ts = ue.ts 
     AND e.data->>'name' IS NOT NULL
   LIMIT 1),
  ue.usb_device_name
)
WHERE ue.usb_device_name = 'Unknown USB Device';