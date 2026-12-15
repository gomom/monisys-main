FROM supabase/postgres:15.8.1.060
# First-boot init: service-role passwords, JWT settings, realtime schema.
COPY deploy/db/init/99-roles.sql /docker-entrypoint-initdb.d/init-scripts/99-roles.sql
COPY deploy/db/init/99-jwt.sql /docker-entrypoint-initdb.d/init-scripts/99-jwt.sql
COPY deploy/db/init/99-realtime.sql /docker-entrypoint-initdb.d/migrations/99-realtime.sql
