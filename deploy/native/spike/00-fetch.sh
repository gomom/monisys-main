#!/usr/bin/env bash
# Fetch every pinned artifact for the spike into $SPIKE_DL and verify it.
# Versions match today's Docker images (GoTrue, PostgREST, Storage API) so the
# cutover (task N7) has no schema-version change. Re-running skips files already present.
set -euo pipefail
: "${SPIKE_DL:?}"
mkdir -p "$SPIKE_DL"/{debs,bin,init,ext,sbmig}
cd "$SPIKE_DL"

fetch() { # url dest [sha256]
  [[ -s "$2" ]] || curl -fsSL --retry 3 -m 600 -C - -o "$2" "$1"
  if [[ -n "${3:-}" ]]; then echo "$3  $2" | sha256sum -c --quiet; fi
}

# PostgreSQL 16 + pg_cron from the distro archive (unpacked, not installed: no root needed).
( cd debs && [[ -n "$(ls ./*.deb 2>/dev/null)" ]] || apt-get download postgresql-16 postgresql-client-16 postgresql-16-cron libpq5 )
for f in debs/*.deb; do dpkg-deb -x "$f" pgroot; done

# Service binaries. SHA-256 from the GitHub release metadata; PostgREST publishes none, so it
# was verified byte-identical to /bin/postgrest in the postgrest/postgrest:v12.2.12 image.
fetch https://github.com/supabase/auth/releases/download/v2.177.0/auth-v2.177.0-x86.tar.gz auth.tar.gz \
  fa48b1c1df11576c87b23e7f189ac6f01cd95265244eed7ff8a4e647858a0428
fetch https://github.com/PostgREST/postgrest/releases/download/v12.2.12/postgrest-v12.2.12-linux-static-x86-64.tar.xz postgrest.tar.xz \
  5de4092f1719da3353c40bf96c8dec6913f2254a7cd0b61cc05f233153b557d5
fetch https://github.com/denoland/deno/releases/download/v2.9.8/deno-x86_64-unknown-linux-gnu.zip deno.zip \
  e890975bc2549807bbcc0b584ffafda72cc7c93349dd99c80483dd784f6c4609
fetch https://codeload.github.com/supabase/storage/tar.gz/refs/tags/v1.25.7 storage-src.tar.gz \
  e78eae356f8e2eac9e9e801c620f1030257913c982eb29b2c91c5e13691fe007
fetch https://codeload.github.com/pgmq/pgmq/tar.gz/refs/tags/v1.13.1 pgmq-src.tar.gz \
  67221f288f42f95c002a64df40f7d660e765e32df8ada0f2672ba915a14827f7
mkdir -p pgmq storage
tar -xzf pgmq-src.tar.gz -C pgmq --strip-components=1
tar -xzf storage-src.tar.gz -C storage --strip-components=1
tar -xzf auth.tar.gz -C bin
tar -xJf postgrest.tar.xz -C bin
python3 -I -c 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' deno.zip bin
chmod +x bin/auth bin/postgrest bin/deno

# Supabase's own role/schema bootstrap, from the tag of the DB image used today (15.8.1.060).
for f in 00000000000000-initial-schema.sql 00000000000001-auth-schema.sql \
         00000000000002-storage-schema.sql 00000000000003-post-setup.sql; do
  fetch "https://raw.githubusercontent.com/supabase/postgres/15.8.1.060/migrations/db/init-scripts/$f" "init/$f"
done

# ...then the image's own migrations (ownership hand-over, grants, timeouts), same tag.
mkdir -p sbmig
for f in \
  10000000000000_demote-postgres.sql \
  20211115181400_update-auth-permissions.sql \
  20211118015519_create-realtime-schema.sql \
  20211122051245_update-realtime-permissions.sql \
  20211124212715_update-auth-owner.sql \
  20211130151719_update-realtime-permissions.sql \
  20220118070449_enable-safeupdate-postgrest.sql \
  20220126121436_finer-postgrest-triggers.sql \
  20220224211803_fix-postgrest-supautils.sql \
  20220317095840_pg_graphql.sql \
  20220321174452_fix-postgrest-alter-type-event-trigger.sql \
  20220322085208_gotrue-session-limit.sql \
  20220404205710_pg_graphql-on-by-default.sql \
  20220609081115_grant-supabase-auth-admin-and-supabase-storage-admin-to-postgres.sql \
  20220613123923_pg_graphql-pg-dump-perms.sql \
  20220713082019_pg_cron-pg_net-temp-perms-fix.sql \
  20221028101028_set_authenticator_timeout.sql \
  20221103090837_revoke_admin.sql \
  20221207154255_create_pgsodium_and_vault.sql \
  20230201083204_grant_auth_roles_to_postgres.sql \
  20230224042246_grant_extensions_perms_for_postgres.sql \
  20230306081037_grant_pg_monitor_to_postgres.sql \
  20230327032006_grant_auth_roles_to_supabase_storage_admin.sql \
  20230529180330_alter_api_roles_for_inherit.sql \
  20231013070755_grant_authenticator_to_supabase_storage_admin.sql \
  20231017062225_grant_pg_graphql_permissions_for_custom_roles.sql \
  20231020085357_revoke_writes_on_cron_job_from_postgres.sql \
  20231130133139_set_lock_timeout_to_authenticator_role.sql \
  20240124080435_alter_lo_export_lo_import_owner.sql \
  20240606060239_grant_predefined_roles_to_postgres.sql \
  20241031003909_create_orioledb.sql \
  20241215003910_backfill_pgmq_metadata.sql \
  20250205060043_disable_log_statement_on_internal_roles.sql \
  20250205144616_move_orioledb_to_extensions_schema.sql \
  20250218031949_pgsodium_mask_role.sql \
  20250220051611_pg_net_perms_fix.sql \
  20250312095419_pgbouncer_ownership.sql; do
  fetch "https://raw.githubusercontent.com/supabase/postgres/15.8.1.060/migrations/db/migrations/$f" "sbmig/$f"
done

# pgjwt (pure SQL, required by the initial schema), pinned to a commit.
for f in pgjwt.control pgjwt--0.2.0.sql; do
  fetch "https://raw.githubusercontent.com/michelp/pgjwt/f3d82fd30151e754e19ce5d6a06c71c20689ce3d/$f" "ext/$f"
done
echo "fetch: ok"
