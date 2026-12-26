# MoniSys @VERSION@: install on a server

**The server needs:** 64-bit Intel/AMD Linux, Docker Engine 24+ with the Compose plugin 2.20+, 4 GB of memory, 15 GB of free disk. No internet access, no other software.

## Install

Copy the ZIP to the server, then:

```bash
unzip monisys-@VERSION@.zip
cd monisys-@VERSION@
sudo sh install.sh --address 192.168.1.50 --company "My Company" --admin-email admin@example.com
```

Use your own values. `--address` is the server's fixed IP or name, as browsers and agents reach it. No `unzip` on the server? Use `sudo apt install unzip`, or unzip on your PC and copy the folder.

This takes a few minutes. It loads the images, writes the settings and secrets to `.env`, starts MoniSys and prints the console's address. **The database migrations run by themselves** at every start, before the console opens.

Sign in with the administrator's e-mail and its first password:

```bash
sudo grep ADMIN_PASSWORD .env
```

Keep a copy of `.env` somewhere safe: without it, the data cannot be opened. Allow ports 3000 (console) and 8000 (API) through the firewall.

## First steps in the console

| To | Go to |
|---|---|
| Set how many devices each plan allows, or a limit for one company | Admin → Licenses |
| Add a company and its administrator | Admin → Companies |
| Connect computers: create the company's agent key | Admin → API Docs |

- Each company has its own users, devices, data and subscription, and sees only its own.
- The first company has the Enterprise plan (9999 devices). New companies start on a Starter trial (10 devices).
- At the limit, new devices are refused with a clear message; registered ones keep working. Removing a device frees its place.

## What is in the ZIP

| File | What it is |
|---|---|
| `install.sh` | installs and updates |
| `docker-compose.yml` | the services |
| `CHANGES.md` | what is new in each version |
| `images.tar.gz`, `images.sha256` | all Docker images, version @VERSION@, and their checksum |
| `env.template` | every setting, explained |
| `scripts/set-address.sh` | changes the server's address later |
| `caddy/Caddyfile` | optional HTTPS |

## Everyday commands

Run them in this folder, with `sudo` if needed.

| To | Run |
|---|---|
| See what is running | `docker compose ps` |
| See the migrations | `docker compose logs bootstrap` |
| Run the migrations by hand | `docker compose run --rm bootstrap` |
| Apply a change in `.env` | `docker compose up -d` |
| Stop / start | `docker compose stop` / `docker compose up -d` |

## Back up

Run in this folder as root (`sudo -s`). MoniSys stops for a moment, so the copy is consistent.

```bash
umask 077
docker compose stop
for v in db-data db-config storage-data; do docker run --rm -u 0 --entrypoint tar -v monisys_$v:/v:ro monisys/logship:@VERSION@ cz --xattrs --xattrs-include='user.*' -C /v . > $v.tgz || echo "BACKUP FAILED: $v"; done
docker compose up -d
```

Keep the three `.tgz` files **and** `.env`, in a private place. On an installation built from source, write `monisys/logship:latest` instead of `:@VERSION@`.

Keep the command as it is: `--xattrs` saves the file details that the storage service needs to open screenshots, and the `tar` in the other images ignores them. Backups made with the command from before December 26, 2026 lack them: the database is complete, but restored screenshots do not open.

## Update from an older version

1. Unzip the new version next to the old one, and copy the old `.env` into the new folder.
2. In the new folder, load the images (nothing changes yet): `sudo sh install.sh --no-start`
3. Stop and back up: the first three commands of **Back up**, in the new folder.
4. Update: `sudo sh install.sh`

Data stays in Docker volumes; new migrations are applied by themselves. **From a version without company profiles:** data that belongs to no company is assigned to the default one, which is the oldest. From an installation built from source: also switch off its timers, because the `scheduler` service replaces them: `systemctl --user disable --now monisys-notify.timer monisys-retention.timer`

**From a version without infrastructure logs** (before 1.2.0): `install.sh` adds the new `INFRA_LOG_SECRET` to `.env` by itself; nothing to do.

There is no downgrade: to go back, restore the backup with the old version, but with the restore command below, not the one in the old README.

## Move an installation to this server, or restore a backup

Put the old `.env` and the three `.tgz` files in this folder, on a server **without** MoniSys data, then as root (`sudo -s`):

```bash
sh install.sh --no-start
docker compose up --no-start
for v in db-data db-config storage-data; do docker run --rm -i -u 0 --entrypoint tar -v monisys_$v:/v monisys/logship:@VERSION@ xz --xattrs --xattrs-include='user.*' -C /v < $v.tgz || echo "RESTORE FAILED: $v"; done
sh install.sh
```

If the address changed: `./scripts/set-address.sh --site http://NEW:3000 --api http://NEW:8000`, then point the agents to it.

## HTTPS (recommended)

Without it, passwords and screenshots cross the network unencrypted. With two public names pointing to this server and ports 80 and 443 open, set in `.env`:

```ini
WEB_DOMAIN=monitor.example.com
API_DOMAIN=api.monitor.example.com
SITE_URL=https://monitor.example.com
API_EXTERNAL_URL=https://api.monitor.example.com
PUBLIC_BIND_ADDR=127.0.0.1
```

Then run `docker compose --profile tls up -d`. If you already have a reverse proxy, point it to ports 3000 and 8000 instead.

## If something goes wrong

| Message | What to do |
|---|---|
| `MoniSys data already exists … no .env` | Copy the installation's `.env` into this folder. |
| `images.tar.gz is damaged` | Copy the ZIP again. |
| `port is already allocated` | Change `WEB_PORT` or `GATEWAY_PORT` in `.env`, and the same port in `SITE_URL` or `API_EXTERNAL_URL`; run `sh install.sh` again. |
| `did not start` | `docker compose logs bootstrap` names the failed migration. A failed migration changes nothing; run `sh install.sh` again after fixing it. |
| No *Infrastructure* entries in System Status → Logs | `docker compose logs logship`. It names a missing `INFRA_LOG_SECRET`, or a Docker data folder other than `/var/lib/docker`: set `DOCKER_ROOT_DIR` in `.env` (see `docker info`, "Docker Root Dir") and run `sh install.sh` again. |
