-- service_role (used by all edge functions: agent-ingest, admin-create-user, audit-log,
-- cleanup-stale-sessions, purge-old-data) was missing SELECT/INSERT/UPDATE/DELETE on every
-- table in public — it only had TRUNCATE/REFERENCES/TRIGGER/MAINTAIN. That silently broke
-- all edge-function reads/writes (RLS is bypassed for service_role, but table-level GRANTs
-- still apply and were never issued for it). Grant it full access, matching the trusted
-- backend role it's meant to be, and make that the default for future tables too.
DO $$
DECLARE
  tbl text;
BEGIN
  FOR tbl IN SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);
  END LOOP;
END
$$;

GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
