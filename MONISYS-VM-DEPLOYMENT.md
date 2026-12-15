# Monisys DLP — VM-Native Build & Deployment Runbook

**Companion to:** `MONISYS-DLP-DESIGN.md` (architecture rationale lives there; this is the how-to-build.)
**Date:** 2026-11-30
**Target OS:** Ubuntu Server 24.04 LTS (commands shown for it; RHEL 9 / Rocky notes inline).
**Model:** every component runs as a **native systemd service** — no Docker, no Compose.

---

## 0. The one decision that changes because you're not using Docker

The architecture doc assumed Supabase as the spine. **Supabase is distributed as Docker images and is painful to run natively** — so for a VM-native build, drop it and use discrete native services:

| Was (Docker/Supabase) | Is (VM-native) | Why |
|---|---|---|
| Supabase Postgres | **PostgreSQL 16 (PGDG apt) + TimescaleDB** | Plain, native, well-packaged |
| GoTrue (Supabase auth) | **Keycloak 26 (systemd + Java 21)** | Native-friendly, real RBAC/MFA/SSO |
| Supabase Storage | **MinIO (native binary + systemd)** | Single Go binary, S3-compatible |
| Supabase Realtime | **WebSocket endpoint inside `monisys-api`** | One less moving part |
| PostgREST (auto REST) | **Explicit FastAPI routes** | You control the surface; skip it |
| Edge Functions | **FastAPI service + systemd** | Already the plan |

Net stack to install: **PostgreSQL, Redis, MinIO, step-ca, Keycloak, Apache Tika, the FastAPI API + workers, the Next.js console, Nginx (TLS), Prometheus + node_exporter + Grafana + Loki + promtail.**

---

## 1. Topology — pick one

### Option A — Single VM (MVP / ≤50–100 endpoints)
Everything on one host. Simplest to secure and back up; it is a **single point of failure** — fine to start, plan to split.

```
┌───────────────────────── VM: monisys-01 (Ubuntu 24.04) ─────────────────────────┐
│  nginx :443  ──┬── console (Next.js :3000)                                        │
│                ├── monisys-api (gunicorn/uvicorn :8000)  ── Redis :6379 (local)   │
│                └── keycloak :8080 (admin SSO)            ── PostgreSQL :5432       │
│  workers (celery) ── Tika :9998 ── MinIO :9000/:9001                              │
│  step-ca :9000-pki    Prometheus :9090  Grafana :3001  Loki :3100                 │
│  (all inter-service traffic on 127.0.0.1 except :443)                            │
└───────────────────────────────────────────────────────────────────────────────┘
          ▲ 443/mTLS
   endpoints (Win/mac/Linux agents)
```
**Spec:** 8 vCPU / 32 GB RAM / 1 TB SSD (see design doc §5 for the screenshot-storage math). Minimal lab: 4 vCPU / 16 GB / 250 GB.

### Option B — Three VMs (recommended for production)
Separate failure/trust domains. Data tier is never reachable from the internet/agents.

```mermaid
flowchart LR
  A[Agents\nWin/mac/Linux] -- 443 mTLS --> P

  subgraph APP["VM1: app tier (DMZ-facing)"]
    P[nginx :443 TLS]
    API[monisys-api :8000]
    WRK[inspection workers]
    KC[keycloak :8080]
    CON[console :3000]
    TK[tika :9998]
    P --> CON
    P --> API
    P --> KC
    API --> WRK
    WRK --> TK
  end

  subgraph DATA["VM2: data tier (private only)"]
    PG[(PostgreSQL :5432)]
    RD[(Redis :6379)]
    MO[(MinIO :9000)]
    CA[step-ca PKI]
  end

  subgraph OBS["VM3: observability + backups"]
    PR[Prometheus :9090]
    GR[Grafana :3001]
    LO[Loki :3100]
    BK[backup target]
  end

  API --> PG
  API --> RD
  API --> MO
  WRK --> PG
  WRK --> MO
  API --> CA
  APP -. metrics/logs .-> OBS
  DATA -. metrics/logs .-> OBS
  PG -. WAL/dumps .-> BK
  MO -. replication .-> BK
```

| VM | Role | Spec (≈200 endpoints) |
|---|---|---|
| **VM1 app** | nginx, api, workers, keycloak, console, tika | 4 vCPU / 8 GB / 60 GB |
| **VM2 data** | postgres, redis, minio, step-ca | 4 vCPU / 16 GB / **1 TB SSD** |
| **VM3 obs** | prometheus, grafana, loki, backup store | 2 vCPU / 8 GB / 500 GB |

The steps below are written for **Option A** (one host). For Option B, run each tier's sections on the matching VM and change `127.0.0.1` to the private IP of the data VM in the app configs; the firewall matrix (§4) shows exactly what to open between tiers.

---

## 2. Global requirements & conventions

**Before you start, have these in hand:**
- A VM (or 3) on Ubuntu 24.04 LTS, patched, with a **static private IP** (e.g. `192.168.1.25`) and a **DNS name** you control for TLS (e.g. `monisys.corp.local` → that IP). Public Let's Encrypt **will not** issue for a private IP, so TLS comes from your **internal CA (step-ca)** — agents must trust its root (§6).
- Sudo access; outbound internet during install (for apt/binaries) — or a mirror if the VM is air-gapped.
- A password manager / vault to hold the generated secrets below.

**Conventions used throughout:**
- Each service runs under its **own non-login system user**, data under `/srv/monisys/<svc>`, config under `/etc/monisys/<svc>`.
- Every unit gets systemd sandboxing (`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, explicit `ReadWritePaths`).
- Firewall default-deny with `ufw`; only `443` faces agents.

```bash
# base packages + firewall skeleton (run on every VM)
sudo apt update && sudo apt -y upgrade
sudo apt -y install ufw curl gnupg2 ca-certificates lsb-release jq unzip \
     python3.12 python3.12-venv python3-pip build-essential
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw enable
sudo timedatectl set-timezone UTC          # UTC everywhere; makes event timelines sane
```
> RHEL 9: swap `apt` for `dnf`, `ufw` for `firewalld`, enable EPEL. Python 3.12 via `dnf install python3.12`.

---

## 3. Deployment order (dependency graph)

Install in this order — each depends on the ones before it:

```
1 OS baseline + firewall      →  2 PostgreSQL      →  3 Redis       →  4 MinIO
→  5 step-ca (PKI)            →  6 Keycloak (DB=PG) →  7 Tika
→  8 monisys-api + workers    →  9 console          → 10 nginx + TLS
→ 11 observability            → 12 backups          → 13 validation
```

---

## 4. Firewall / port matrix

| Port | Service | Single-VM exposure | 3-VM exposure |
|---|---|---|---|
| 443 | nginx (agents + admins) | **public to endpoints** | public on app VM |
| 80 | nginx (redirect→443) | public | public on app VM |
| 8000 | monisys-api | 127.0.0.1 | app VM localhost (behind nginx) |
| 3000 | console | 127.0.0.1 | app VM localhost |
| 8080 | keycloak | 127.0.0.1 | app VM localhost |
| 9998 | tika | 127.0.0.1 | app VM localhost |
| 5432 | postgres | 127.0.0.1 | **data VM, allow only app VM IP** |
| 6379 | redis | 127.0.0.1 | data VM, allow only app VM IP |
| 9000 | minio API | 127.0.0.1 | data VM, allow only app VM IP |
| 9001 | minio console | 127.0.0.1 (SSH-tunnel to reach) | data VM, admin subnet only |
| 9000-pki | step-ca | 127.0.0.1 | data VM, allow app VM IP |
| 9090/3001/3100 | prometheus/grafana/loki | 127.0.0.1 / admin subnet | obs VM, admin subnet only |

Rule of thumb: **nothing but 443 (and 80→443) is ever world-reachable.** Everything else is localhost or locked to a named source IP.

---

## 5. Data tier

### 5.1 PostgreSQL 16 + TimescaleDB
```bash
# PGDG repo
sudo apt -y install postgresql-common
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
# TimescaleDB repo
echo "deb https://packagecloud.io/timescale/timescaledb/ubuntu/ $(lsb_release -cs) main" \
  | sudo tee /etc/apt/sources.list.d/timescaledb.list
curl -fsSL https://packagecloud.io/timescale/timescaledb/gpgkey | \
  sudo gpg --dearmor -o /etc/apt/trusted.gpg.d/timescaledb.gpg
sudo apt update
sudo apt -y install postgresql-16 timescaledb-2-postgresql-16
sudo timescaledb-tune --quiet --yes        # sizes shared_buffers/work_mem to the VM
sudo systemctl restart postgresql
```
Create the database, roles, and schema skeleton:
```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE monisys_app LOGIN PASSWORD 'CHANGE_ME_APP';       -- app read/write
CREATE ROLE monisys_ro  LOGIN PASSWORD 'CHANGE_ME_RO';        -- Grafana/Metabase read-only
CREATE ROLE keycloak    LOGIN PASSWORD 'CHANGE_ME_KC';        -- keycloak's own DB
CREATE DATABASE monisys OWNER monisys_app;
CREATE DATABASE keycloak OWNER keycloak;
\c monisys
CREATE EXTENSION IF NOT EXISTS timescaledb;
-- high-volume telemetry as a hypertable (auto time-partitioned)
CREATE TABLE events (
  id          bigint GENERATED ALWAYS AS IDENTITY,
  company_id  uuid NOT NULL,
  device_id   text NOT NULL,
  ts          timestamptz NOT NULL,
  type        text NOT NULL,
  data        jsonb NOT NULL,
  PRIMARY KEY (id, ts)
);
SELECT create_hypertable('events','ts', chunk_time_interval => INTERVAL '1 day');
-- retention: drop telemetry older than 90 days automatically
SELECT add_retention_policy('events', INTERVAL '90 days');
GRANT SELECT ON ALL TABLES IN SCHEMA public TO monisys_ro;
SQL
```
Harden access — keep Postgres on localhost (single VM) or bind to the private IP and restrict in `pg_hba.conf` (3-VM):
```bash
# /etc/postgresql/16/main/postgresql.conf
#   listen_addresses = 'localhost'          # single VM
#   listen_addresses = '10.0.0.20'          # data VM private IP (3-VM)
#   ssl = on                                 # use a step-ca cert for PG too
# /etc/postgresql/16/main/pg_hba.conf  (3-VM: allow only the app VM, require scram+TLS)
#   hostssl  monisys  monisys_app  10.0.0.10/32  scram-sha-256
sudo systemctl restart postgresql
```
**Best practices:** enable `ssl=on` with a step-ca cert; `scram-sha-256` auth; least-privilege roles (app ≠ read-only ≠ keycloak); retention policy does your GDPR minimization automatically.

### 5.2 Redis (queue + cache + rate-limit)
```bash
sudo apt -y install redis-server
sudo sed -i 's/^# requirepass .*/requirepass CHANGE_ME_REDIS/' /etc/redis/redis.conf
sudo sed -i 's/^bind .*/bind 127.0.0.1 ::1/' /etc/redis/redis.conf   # or data-VM IP for 3-VM
# durability for the spool-flush queue + a memory ceiling
echo -e "appendonly yes\nmaxmemory 1gb\nmaxmemory-policy noeviction" | \
  sudo tee -a /etc/redis/redis.conf
sudo systemctl enable --now redis-server
```
> `noeviction` (not `allkeys-lru`) so a full Redis **errors loudly** instead of silently dropping queued events.

### 5.3 MinIO (object storage for screenshots/files)
```bash
sudo useradd -r -s /sbin/nologin minio-user
sudo mkdir -p /srv/monisys/minio && sudo chown minio-user: /srv/monisys/minio
sudo curl -fsSL https://dl.min.io/server/minio/release/linux-amd64/minio -o /usr/local/bin/minio
sudo chmod +x /usr/local/bin/minio

sudo tee /etc/default/minio >/dev/null <<'EOF'
MINIO_VOLUMES="/srv/monisys/minio"
MINIO_OPTS="--address 127.0.0.1:9000 --console-address 127.0.0.1:9001"
MINIO_ROOT_USER=monisys-admin
MINIO_ROOT_PASSWORD=CHANGE_ME_MINIO_32CHARS_MIN
EOF

sudo tee /etc/systemd/system/minio.service >/dev/null <<'EOF'
[Unit]
Description=MinIO
After=network-online.target
Wants=network-online.target
[Service]
User=minio-user
Group=minio-user
EnvironmentFile=/etc/default/minio
ExecStart=/usr/local/bin/minio server $MINIO_OPTS $MINIO_VOLUMES
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/srv/monisys/minio
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload && sudo systemctl enable --now minio
```
Create buckets + a lifecycle (screenshots self-expire — ties to retention/§12 of the design):
```bash
curl -fsSL https://dl.min.io/client/mc/release/linux-amd64/mc -o /usr/local/bin/mc
sudo chmod +x /usr/local/bin/mc
mc alias set local http://127.0.0.1:9000 monisys-admin CHANGE_ME_MINIO_32CHARS_MIN
mc mb local/screenshots local/captured-files
mc ilm rule add --expiry-days 90 local/screenshots      # auto-delete after 90d
mc encrypt set sse-s3 local/screenshots                 # server-side encryption at rest
```
**Best practice:** the app serves blobs to the console only via **short-lived presigned URLs** it mints (so every view is auth'd + auditable); the console never holds MinIO creds.

---

## 6. PKI — step-ca (device certs + internal TLS)

This is what replaces the shared API key and gives you TLS on a private IP.
```bash
# smallstep CLI + CA
wget -O step.deb https://dl.smallstep.com/cli/docs-ca-install/latest/step-cli_amd64.deb
wget -O step-ca.deb https://dl.smallstep.com/certificates/docs-ca-install/latest/step-ca_amd64.deb
sudo dpkg -i step.deb step-ca.deb
sudo useradd -r -s /sbin/nologin step && sudo mkdir -p /srv/monisys/step && sudo chown step: /srv/monisys/step

sudo -u step STEPPATH=/srv/monisys/step step ca init \
  --name "Monisys Internal CA" \
  --dns "monisys.corp.local" --dns "127.0.0.1" \
  --address ":9000" \
  --provisioner "admin@aromastudios.com"
# → writes root_ca.crt (this is what agents must trust) + intermediate + config
```
Run it as a service (systemd unit pointing at `step-ca /srv/monisys/step/config/ca.json`, `User=step`, same sandboxing block as MinIO). Then:
- **Server TLS:** issue a cert for `monisys.corp.local` and hand it to nginx, Postgres, MinIO.
- **Device certs:** the enrollment flow (design §9) calls step-ca to mint a short-lived client cert per device; nginx verifies it (mTLS) on `/ingest` and `/enroll`.
- **Agents ship with `root_ca.crt` pinned** — copy it into the agent package so the Python/Go agent trusts the server over TLS on the LAN IP.

---

## 7. Keycloak (admin SSO, MFA, RBAC)

```bash
sudo apt -y install temurin-21-jdk || sudo apt -y install openjdk-21-jdk
sudo useradd -r -s /sbin/nologin keycloak
cd /opt && sudo curl -fsSL -o kc.zip \
  https://github.com/keycloak/keycloak/releases/download/26.0.7/keycloak-26.0.7.zip
sudo unzip kc.zip && sudo mv keycloak-26.0.7 keycloak && sudo chown -R keycloak: /opt/keycloak

sudo tee /opt/keycloak/conf/keycloak.conf >/dev/null <<'EOF'
db=postgres
db-url=jdbc:postgresql://127.0.0.1:5432/keycloak
db-username=keycloak
db-password=CHANGE_ME_KC
hostname=monisys.corp.local
http-enabled=true
http-host=127.0.0.1
proxy-headers=xforwarded
EOF
sudo -u keycloak /opt/keycloak/bin/kc.sh build
```
systemd unit runs `kc.sh start --optimized`, `User=keycloak`, with `KEYCLOAK_ADMIN`/`KEYCLOAK_ADMIN_PASSWORD` set for first boot. In the Keycloak admin UI (reach it via nginx `/auth`):
- Create realm **monisys**; define roles **super-admin, policy-admin, incident-analyst, auditor**.
- **Require MFA (OTP)** for all users.
- Create an OIDC client for the console (auth-code + PKCE) and one confidential client for `monisys-api` to validate tokens.
- Later: wire SAML/OIDC to your IdP + SCIM for provisioning.

---

## 8. Content inspection — Apache Tika

```bash
sudo useradd -r -s /sbin/nologin tika
sudo mkdir -p /opt/tika && cd /opt/tika
sudo curl -fsSL -o tika-server.jar \
  https://dlcdn.apache.org/tika/3.0.0/tika-server-standard-3.0.0.jar
sudo chown -R tika: /opt/tika
sudo tee /etc/systemd/system/tika.service >/dev/null <<'EOF'
[Unit]
Description=Apache Tika Server
After=network.target
[Service]
User=tika
ExecStart=/usr/bin/java -jar /opt/tika/tika-server.jar --host 127.0.0.1 --port 9998
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload && sudo systemctl enable --now tika
```
Tika extracts text from PDF/Office/zip; your workers then run **Presidio** (installed in the app venv, §9) on that text.

---

## 9. App tier — `monisys-api` + inspection workers

> The FastAPI app and worker code are *your* build (design §3-C/D). This section is the **deploy pattern**: venv + gunicorn + systemd. Drop your repo at `/opt/monisys/api`.

```bash
sudo useradd -r -s /sbin/nologin monisys
sudo mkdir -p /opt/monisys/api /etc/monisys /var/log/monisys /srv/monisys/spool
sudo chown -R monisys: /opt/monisys /var/log/monisys /srv/monisys/spool

# deploy code (git clone or rsync your build), then build the venv
sudo -u monisys python3.12 -m venv /opt/monisys/api/venv
sudo -u monisys /opt/monisys/api/venv/bin/pip install --upgrade pip wheel
sudo -u monisys /opt/monisys/api/venv/bin/pip install \
  fastapi "uvicorn[standard]" gunicorn asyncpg sqlalchemy pydantic-settings \
  redis celery boto3 "presidio-analyzer" "presidio-anonymizer" spacy apprise \
  python-jose cryptography httpx
sudo -u monisys /opt/monisys/api/venv/bin/python -m spacy download en_core_web_lg
```
Secrets file (root-owned, `0640`, group `monisys`) — **never** commit these:
```bash
sudo tee /etc/monisys/api.env >/dev/null <<'EOF'
DATABASE_URL=postgresql+asyncpg://monisys_app:CHANGE_ME_APP@127.0.0.1:5432/monisys
REDIS_URL=redis://:CHANGE_ME_REDIS@127.0.0.1:6379/0
S3_ENDPOINT=http://127.0.0.1:9000
S3_ACCESS_KEY=monisys-admin
S3_SECRET_KEY=CHANGE_ME_MINIO_32CHARS_MIN
TIKA_URL=http://127.0.0.1:9998
OIDC_ISSUER=https://monisys.corp.local/auth/realms/monisys
STEP_CA_URL=https://127.0.0.1:9000
POLICY_SIGNING_KEY=/etc/monisys/policy_ed25519        # private key, 0600, monisys-owned
SPOOL_DIR=/srv/monisys/spool
EOF
sudo chown root:monisys /etc/monisys/api.env && sudo chmod 640 /etc/monisys/api.env
# generate the Ed25519 key that signs policy bundles (agents pin the public half)
sudo -u monisys openssl genpkey -algorithm ed25519 -out /etc/monisys/policy_ed25519
sudo chmod 600 /etc/monisys/policy_ed25519
```
API systemd unit:
```bash
sudo tee /etc/systemd/system/monisys-api.service >/dev/null <<'EOF'
[Unit]
Description=Monisys API
After=network.target postgresql.service redis-server.service minio.service
Wants=postgresql.service redis-server.service minio.service
[Service]
User=monisys
Group=monisys
EnvironmentFile=/etc/monisys/api.env
WorkingDirectory=/opt/monisys/api
ExecStart=/opt/monisys/api/venv/bin/gunicorn app.main:app \
  -k uvicorn.workers.UvicornWorker -w 4 -b 127.0.0.1:8000 \
  --access-logfile /var/log/monisys/api.access.log \
  --error-logfile /var/log/monisys/api.error.log
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/log/monisys /srv/monisys/spool
[Install]
WantedBy=multi-user.target
EOF
```
Worker unit (same env, same user) runs Celery:
```
ExecStart=/opt/monisys/api/venv/bin/celery -A app.worker worker --concurrency=2 --loglevel=INFO
```
```bash
sudo systemctl daemon-reload && sudo systemctl enable --now monisys-api monisys-worker
```
**Best practices:** run DB migrations (Alembic) as a `oneshot` unit *before* the API starts; keep `-w 4` ≈ CPU cores; workers scale independently of the API; the signing key and `api.env` are the two things that must never leak.

---

## 10. Console (Next.js)

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt -y install nodejs
sudo mkdir -p /opt/monisys/console && sudo chown -R monisys: /opt/monisys/console
# deploy your console build, then:
sudo -u monisys bash -c 'cd /opt/monisys/console && npm ci && npm run build'
```
systemd unit runs `npm run start` (`next start -p 3000`) as `monisys`, bound to `127.0.0.1:3000`, env pointing `NEXT_PUBLIC_API=https://monisys.corp.local/api` and the OIDC client config. (If you export a static build, skip the service and let nginx serve the files.)

---

## 11. nginx + TLS (the only public door)

```bash
sudo apt -y install nginx
# issue the server cert from step-ca:
sudo -u step STEPPATH=/srv/monisys/step step ca certificate monisys.corp.local \
  /etc/ssl/monisys/server.crt /etc/ssl/monisys/server.key --provisioner admin@aromastudios.com
```
```nginx
# /etc/nginx/sites-available/monisys
map $ssl_client_verify $agent_ok { default 0; SUCCESS 1; }

server { listen 80; server_name monisys.corp.local; return 301 https://$host$request_uri; }

server {
  listen 443 ssl;
  http2 on;
  server_name monisys.corp.local;

  ssl_certificate     /etc/ssl/monisys/server.crt;
  ssl_certificate_key /etc/ssl/monisys/server.key;
  ssl_protocols TLSv1.2 TLSv1.3;

  # mTLS material for agent routes (step-ca root + intermediate)
  ssl_client_certificate /srv/monisys/step/certs/root_ca.crt;
  ssl_verify_client optional;
  ssl_verify_depth 2;

  # agents: require a valid device cert
  location ~ ^/(ingest|enroll) {
    if ($agent_ok = 0) { return 403; }
    client_max_body_size 50m;          # screenshot/file batches
    proxy_pass http://127.0.0.1:8000;
    proxy_set_header X-SSL-Client-DN $ssl_client_s_dn;
  }
  location /api  { proxy_pass http://127.0.0.1:8000; }
  location /auth { proxy_pass http://127.0.0.1:8080; }   # keycloak
  location /     { proxy_pass http://127.0.0.1:3000; }   # console

  add_header Strict-Transport-Security "max-age=63072000" always;
}
```
```bash
sudo ln -s /etc/nginx/sites-available/monisys /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo ufw allow 80,443/tcp
```
**Point the agents** `config.json` → `https://monisys.corp.local/functions/v1/agent-ingest` (keep the path your agent expects, route it in the API) and **ship `root_ca.crt`** in the agent package so TLS validates on the LAN.

---

## 12. Observability

```bash
# node_exporter (every VM)
sudo useradd -r -s /sbin/nologin node_exporter
sudo curl -fsSL https://github.com/prometheus/node_exporter/releases/latest/download/node_exporter-linux-amd64.tar.gz | sudo tar xz -C /tmp
sudo mv /tmp/node_exporter-*/node_exporter /usr/local/bin/   # + systemd unit, bind :9100 localhost

# Prometheus + Grafana + Loki (obs VM, or localhost on single-VM)
sudo apt-get install -y apt-transport-https software-properties-common
sudo mkdir -p /etc/apt/keyrings
curl -fsSL https://apt.grafana.com/gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/grafana.gpg
echo "deb [signed-by=/etc/apt/keyrings/grafana.gpg] https://apt.grafana.com stable main" | \
  sudo tee /etc/apt/sources.list.d/grafana.list
sudo apt update && sudo apt -y install grafana loki promtail prometheus
sudo systemctl enable --now prometheus grafana-server loki promtail
```
- Prometheus scrapes node_exporter + the app's `/metrics`; alert on disk >80% (storage fills fastest), service down, queue depth.
- Grafana reads Postgres via the **`monisys_ro`** role for DLP dashboards; promtail ships `/var/log/monisys/*` to Loki.
- Keep ops alerting (Alertmanager) **separate** from DLP incident alerting (Apprise in the workers).
- The **admin-action audit log** (who viewed/exported whose screenshots) is an append-only Postgres table written only by the API — no UPDATE/DELETE grant; this is a compliance requirement, not optional.

---

## 13. Backups

```bash
sudo apt -y install pgbackrest restic
# pgBackRest: full + WAL archiving of 'monisys' to an OFF-box target (obs VM or NAS)
#   /etc/pgbackrest/pgbackrest.conf  → repo on remote host, retention 2 fulls
# schedule: full weekly, diff daily, continuous WAL  (systemd timers)
mc mirror --watch local/screenshots backup/screenshots   # MinIO → second location
restic -r sftp:backup:/restic init                        # config + secrets (encrypted)
```
**Rules:** backups land **off the VM**, are **encrypted**, and you **test a restore on a schedule** — an untested backup is a hope. Include `/etc/monisys` (secrets/signing key) and the step-ca material in the encrypted restic set.

---

## 14. Validation smoke test

```bash
# every unit healthy?
systemctl is-active postgresql redis-server minio step-ca keycloak tika \
  monisys-api monisys-worker nginx | sort -u        # expect only "active"

curl -sk https://monisys.corp.local/api/health      # API up behind TLS
mc ls local/                                         # buckets exist
sudo -u postgres psql -d monisys -c "SELECT hypertable_name FROM timescaledb_information.hypertables;"

# agent path, no client cert → must be refused:
curl -sk -o /dev/null -w '%{http_code}\n' https://monisys.corp.local/ingest   # expect 403
# with a test device cert → accepted:
curl -sk --cert dev.crt --key dev.key https://monisys.corp.local/enroll       # expect 200
```
Then enroll one real endpoint, confirm an event lands in `events` and a screenshot object appears in `local/screenshots`, and that viewing it in the console writes an audit-log row.

---

## 15. Operational runbook (quick reference)

- **Start order after reboot** (systemd `After=`/`Wants=` enforce it): postgres → redis → minio → step-ca → keycloak → tika → monisys-api → monisys-worker → console → nginx.
- **Upgrades:** API/console = deploy new code to a new dir, run migrations as the oneshot unit, `systemctl restart` (blue/green by symlink for zero-downtime). Postgres/Keycloak = snapshot the VM + backup DB first.
- **Rotate secrets** (DB, Redis, MinIO, signing key) on a schedule; the signing-key rotation requires pushing the new public key to agents before cutover.
- **Capacity watch:** disk is the first thing to fill — the §12 Prometheus alert on >80% is your early warning; the TimescaleDB retention policy + MinIO lifecycle are what keep it bounded.

---

## 16. Hardening checklist (do not skip)

- [ ] `ufw` default-deny; only 80/443 public; data ports locked to the app VM's IP.
- [ ] Every service = own non-login user + systemd sandbox block.
- [ ] TLS on every hop (nginx, Postgres `ssl=on`, MinIO, Keycloak) from step-ca.
- [ ] **mTLS required** on `/ingest` and `/enroll`; shared `x-api-key` retired.
- [ ] Postgres `scram-sha-256`, least-privilege roles, no superuser for the app.
- [ ] Redis `requirepass` + bound to localhost/private IP + `noeviction`.
- [ ] MinIO SSE on buckets + lifecycle expiry + presigned-URL-only access.
- [ ] Keycloak MFA mandatory; RBAC roles; admin console not public.
- [ ] Secrets in `/etc/monisys` `0640` root:monisys; signing key `0600`; nothing in git.
- [ ] Append-only admin audit log (view/export of employee data is itself logged).
- [ ] Automatic OS updates (`unattended-upgrades`); fail2ban on SSH; SSH keys only.
- [ ] Encrypted off-box backups with a **tested** restore.
- [ ] Retention policies live (Timescale drop + MinIO expiry) — legal minimization.
- [ ] DPIA + monitoring policy + (EU) works-council sign-off **before** any endpoint enrolls (design §12).
- [ ] The `api_key` already shared in chat/repo is rotated/retired.
```
