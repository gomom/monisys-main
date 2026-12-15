-- Realtime keeps its own tenant tables in _realtime (it connects as supabase_admin).
CREATE SCHEMA IF NOT EXISTS _realtime;
ALTER SCHEMA _realtime OWNER TO supabase_admin;
