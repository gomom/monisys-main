# Docker mode for the spike test suites (sourced by env.sh when SPIKE_STACK=docker): the same
# variables and helpers, pointing at the deploy/test-stack copy ("monisys-test") instead of the
# native processes. psql runs inside the test database container; files given with -f are
# streamed over stdin.
set -euo pipefail
: "${TEST_STACK_DIR:?set TEST_STACK_DIR (see deploy/test-stack/up.sh)}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
SPIKE_RUN="$TEST_STACK_DIR/run"; mkdir -p "$SPIKE_RUN"/{tmp,logs,bin}
EDGE_PORT=28080 AUTH_PORT=29999 REST_PORT=23001 STORAGE_PORT=25000
DB_CONTAINER="${DB_CONTAINER:-monisys-test-db-1}"
read_env() { grep -E "^$1=" "$TEST_STACK_DIR/.env" | tail -1 | cut -d= -f2-; }
for v in POSTGRES_PASSWORD JWT_SECRET ANON_KEY SERVICE_ROLE_KEY CRON_SECRET ADMIN_PASSWORD; do
  export "$v=$(read_env "$v")"
done
# psql wrapper (also used as "$PGBIN/psql" by the suites).
cat > "$SPIKE_RUN/bin/psql" <<'PSQL'
#!/usr/bin/env bash
args=(); file=""
while (($#)); do
  if [[ "$1" == "-f" ]]; then file="$2"; shift 2; else args+=("$1"); shift; fi
done
if [[ -n "$file" ]]; then
  exec docker exec -i -e PGPASSWORD="$POSTGRES_PASSWORD" "$DB_CONTAINER" psql -h 127.0.0.1 -U supabase_admin -d postgres "${args[@]}" < "$file"
elif [[ -t 0 ]]; then
  exec docker exec -e PGPASSWORD="$POSTGRES_PASSWORD" "$DB_CONTAINER" psql -h 127.0.0.1 -U supabase_admin -d postgres "${args[@]}"
else
  exec docker exec -i -e PGPASSWORD="$POSTGRES_PASSWORD" "$DB_CONTAINER" psql -h 127.0.0.1 -U supabase_admin -d postgres "${args[@]}"
fi
PSQL
chmod +x "$SPIKE_RUN/bin/psql"
export DB_CONTAINER POSTGRES_PASSWORD
PGBIN="$SPIKE_RUN/bin"
psql_admin() { "$PGBIN/psql" -X -v ON_ERROR_STOP=1 -q "$@"; }
# Notification receivers run on the host's docker0 address; containers reach it as host.docker.internal.
RECV_BIND="${RECV_BIND:-$(ip -4 -o addr show docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1)}"
RECV_HOST="host.docker.internal"
