-- Service roles log in with the shared POSTGRES_PASSWORD (runs once, on first init).
-- Only roles that exist in this image are touched.
\set pgpass `echo "$POSTGRES_PASSWORD"`

SELECT format('ALTER ROLE %I WITH PASSWORD %L', rolname, :'pgpass')
FROM pg_roles
WHERE rolname IN ('authenticator', 'pgbouncer', 'supabase_auth_admin',
                  'supabase_functions_admin', 'supabase_storage_admin')
\gexec
