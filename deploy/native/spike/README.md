# N1 spike: Monisys on native services (no Docker)

Proves the Supabase-compatible stack runs as plain processes on Ubuntu 24.04. Results and findings
are in `docs/adr/0015-native-feasibility.md`. **This is evidence, not the deployment**: tasks
N2–N5 and T4 turn each step into an Ansible role with systemd units.

Runs as an ordinary user (no root, nothing installed system-wide), on `127.0.0.1` high ports, so it
can sit next to the Docker stack.

**Requirements:** `node` (≥ 20), `npm`, `g++`, `make`, `python3`, `jq`, `curl`, `nginx` binary, `apt-get` (download only).

```bash
export SPIKE_DL=/path/to/downloads SPIKE_RUN=/path/to/empty/run-dir   # keep paths short
./00-fetch.sh                                   # pinned artifacts + checksums
(cd "$SPIKE_DL/storage" && npm ci && npm run build)
./10-postgres.sh      # PostgreSQL 16 + Supabase roles/schemas + pg_cron/pgmq/pgjwt   :55432
./20-auth-rest.sh     # GoTrue v2.177.0 :29999, PostgREST v12.2.12 :23001
./30-storage.sh       # Storage API v1.25.7 :25000
./40-migrate.sh       # deploy/bootstrap/bootstrap.sh: 37 Monisys migrations + seed
./45-smoke-core.sh    # 14 checks: auth, MFA, RLS, escalation fix, storage, pgmq, pg_cron
./50-functions-edge.sh  # Deno 2.9.8 router (offline, --cached-only) :29000 + nginx edge :28080
./55-smoke-edge.sh    # 9 checks end-to-end incl. agent-ingest with a screenshot
./60-console.sh       # console built against the edge, served by nginx: http://127.0.0.1:28080
./99-stop.sh
```

Secrets are generated per run into `$SPIKE_RUN/secrets.env` (mode 600) and never printed. The seeded
login is `admin@spike.local` with `ADMIN_PASSWORD` from that file.
