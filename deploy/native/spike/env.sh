# Shared settings for the N1 native-feasibility spike (sourced by the other scripts).
# Everything runs as the invoking user, on 127.0.0.1, on high ports, so it can sit
# next to the existing Docker stack without touching it. Nothing here is production config.
set -euo pipefail

# Docker mode: run the suites against deploy/test-stack instead of the native processes.
if [[ "${SPIKE_STACK:-native}" == docker ]]; then
  . "$(dirname "${BASH_SOURCE[0]}")/env.docker.sh"
  return 0
fi

: "${SPIKE_DL:?set SPIKE_DL to the download dir (binaries, debs, sources)}"
: "${SPIKE_RUN:?set SPIKE_RUN to an empty working dir for data, logs and secrets}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"

PGROOT="$SPIKE_DL/pgroot"
PGBIN="$PGROOT/usr/lib/postgresql/16/bin"
PGSHARE="$PGROOT/usr/share/postgresql/16"
BIN="$SPIKE_DL/bin"
# libpq5 was unpacked, not installed (the Ansible role installs it via apt instead).
export LD_LIBRARY_PATH="$PGROOT/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

PG_PORT=55432
AUTH_PORT=29999
REST_PORT=23001
STORAGE_PORT=25000
FUNCTIONS_PORT=29000
EDGE_PORT=28080          # nginx stand-in for the gateway (HTTP only in the spike)

mkdir -p "$SPIKE_RUN"/{logs,pids,storage}
SECRETS="$SPIKE_RUN/secrets.env"

# Secrets are generated once per run directory and never printed.
if [[ ! -f "$SECRETS" ]]; then
  umask 077
  node -e '
    const c = require("crypto");
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const secret = c.randomBytes(48).toString("base64url");
    const now = Math.floor(Date.now() / 1000), exp = now + 10 * 365 * 86400;
    const sign = (role) => {
      const h = b64({ alg: "HS256", typ: "JWT" }), p = b64({ role, iss: "monisys-spike", iat: now, exp });
      return `${h}.${p}.` + c.createHmac("sha256", secret).update(`${h}.${p}`).digest("base64url");
    };
    console.log(`JWT_SECRET=${secret}`);
    console.log(`ANON_KEY=${sign("anon")}`);
    console.log(`SERVICE_ROLE_KEY=${sign("service_role")}`);
    console.log(`POSTGRES_PASSWORD=${c.randomBytes(24).toString("hex")}`);
    console.log(`ADMIN_PASSWORD=Spike-${c.randomBytes(12).toString("base64url")}`);
  ' > "$SECRETS"
fi
# Added after the first spike: retention cron secret and the policy-signing key pair.
if ! grep -q '^CRON_SECRET=' "$SECRETS"; then
  ( umask 077; echo "CRON_SECRET=$(openssl rand -hex 24)" >> "$SECRETS" )
fi
if ! grep -q '^POLICY_SIGNING_KEY=' "$SECRETS"; then
  kd=$(mktemp -d)
  ( umask 077
    openssl genpkey -algorithm ed25519 -outform DER -out "$kd/k.der" 2>/dev/null
    echo "POLICY_SIGNING_KEY=$(openssl base64 -A -in "$kd/k.der")" >> "$SECRETS"
    echo "POLICY_SIGNING_PUBLIC_KEY=$(openssl pkey -inform DER -in "$kd/k.der" -pubout -outform DER | tail -c 32 | openssl base64 -A)" >> "$SECRETS" )
  rm -rf "$kd"
fi
set -a; . "$SECRETS"; set +a

export PGHOST=127.0.0.1 PGPORT=$PG_PORT PGDATABASE=postgres
RECV_BIND=127.0.0.1; RECV_HOST=127.0.0.1   # notification test receivers (see test-receivers.mjs)
psql_admin() { PGUSER=supabase_admin PGPASSWORD="$POSTGRES_PASSWORD" "$PGBIN/psql" -X -v ON_ERROR_STOP=1 -q "$@"; }

# Start a long-running process detached, with pid file and log; fail if it dies at once.
start_bg() {
  local name="$1"; shift
  if [[ -f "$SPIKE_RUN/pids/$name" ]] && kill -0 "$(cat "$SPIKE_RUN/pids/$name")" 2>/dev/null; then
    echo "$name already running"; return 0
  fi
  setsid nohup "$@" >"$SPIKE_RUN/logs/$name.log" 2>&1 < /dev/null &
  echo $! > "$SPIKE_RUN/pids/$name"
  sleep 2
  kill -0 "$(cat "$SPIKE_RUN/pids/$name")" 2>/dev/null || { echo "$name exited:"; tail -20 "$SPIKE_RUN/logs/$name.log"; return 1; }
  echo "$name started (pid $(cat "$SPIKE_RUN/pids/$name"))"
}

wait_http() { # url, label
  for _ in $(seq 1 60); do curl -fs -m 3 -o /dev/null "$1" && { echo "$2: up"; return 0; }; sleep 1; done
  echo "$2: not reachable at $1"; return 1
}
