#!/bin/sh
# Installs or updates MoniSys on this server. Needs only Docker (with the Compose plugin).
#
#   sh install.sh [options]
#
# First installation (asked for when left out and a terminal is attached):
#   --address NAME_OR_IP   how browsers and agents reach this server (e.g. 192.168.1.50)
#   --company NAME         name of the first company
#   --admin-email EMAIL    e-mail of its administrator
#   --web-port PORT        console port (default 3000)
#   --api-port PORT        API port (default 8000)
#   --no-start             prepare everything, but do not start
#
# Run again: keeps .env and the data, loads this version's images, applies new migrations.
set -eu
cd "$(dirname "$0")"

VERSION=$(cat VERSION)
PROJECT=${COMPOSE_PROJECT_NAME:-monisys}
say() { printf '%s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit "$1"; }

ADDRESS='' COMPANY='' EMAIL='' WEB_PORT='' API_PORT='' START=1 GIVEN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --address|--company|--admin-email|--web-port|--api-port)
      [ $# -ge 2 ] || die "$1 needs a value"
      GIVEN=1
      case "$1" in
        --address) ADDRESS=$2 ;; --company) COMPANY=$2 ;; --admin-email) EMAIL=$2 ;;
        --web-port) WEB_PORT=$2 ;; --api-port) API_PORT=$2 ;;
      esac
      shift 2 ;;
    --no-start) START=0; shift ;;
    -h|--help) usage 0 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; usage 2 ;;
  esac
done

# ---- What this server needs
command -v docker >/dev/null 2>&1 || die "Docker is not installed. See https://docs.docker.com/engine/install/"
docker info >/dev/null 2>&1 || die "cannot talk to Docker: start it, or run this as root (sudo sh install.sh)"
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is missing (package docker-compose-plugin)"
arch=$(docker info --format '{{.Architecture}}')
case "$arch" in x86_64|amd64) ;; *) die "these images are for x86-64 servers; this one is $arch" ;; esac

# The database opens only with the password in .env: never make new secrets over existing data.
if [ ! -f .env ] && docker volume inspect "${PROJECT}_db-data" >/dev/null 2>&1; then
  die "MoniSys data already exists on this server, but there is no .env here.
Copy the .env of that installation into $(pwd) and run this again."
fi
if [ -f .env ] && [ "$GIVEN" = 1 ]; then
  die ".env already exists, so the options would be ignored. Edit .env, or run: sh install.sh"
fi

# ---- Settings
ask() { # text, default -> answer
  [ -t 0 ] || { printf '%s' "$2"; return; }
  printf '%s%s: ' "$1" "${2:+ [$2]}" >&2
  IFS= read -r a || a=''
  printf '%s' "${a:-$2}"
}
port_ok() { case "$1" in ''|*[!0-9]*|??????*) return 1 ;; esac; [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
set_value() { # key value: replaces the line KEY= in .env.new
  K=$1 V=$2 awk 'index($0, ENVIRON["K"] "=") == 1 { print ENVIRON["K"] "=" ENVIRON["V"]; next } { print }' .env.new > .env.tmp
  mv .env.tmp .env.new
}

if [ ! -f .env ]; then
  guess=$(hostname -I 2>/dev/null | awk '{print $1}') || guess=''
  [ -n "$ADDRESS" ] || ADDRESS=$(ask "Address of this server (name or IP)" "$guess")
  [ -n "$COMPANY" ] || COMPANY=$(ask "Company name" "")
  [ -n "$EMAIL" ] || EMAIL=$(ask "Administrator's e-mail" "")
  WEB_PORT=${WEB_PORT:-3000} API_PORT=${API_PORT:-8000}

  printf '%s' "$ADDRESS" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$' || die "--address must be a name or an IPv4 address, without http:// or a port"
  [ -n "$COMPANY" ] && [ "${#COMPANY}" -le 120 ] || die "--company is required (up to 120 characters)"
  case "$COMPANY" in *[\$\"\'\\\#\`]*|*'
'*) die "--company cannot contain \$ \" ' \\ # or a backquote (you can rename the company later, in the console)" ;; esac
  printf '%s' "$EMAIL" | grep -Eq '^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$' || die "--admin-email is required and must be an e-mail address"
  port_ok "$WEB_PORT" && port_ok "$API_PORT" && [ "$WEB_PORT" != "$API_PORT" ] || die "ports must be two different numbers from 1 to 65535"
fi

# ---- Images
sha256sum -c images.sha256 >/dev/null 2>&1 || die "images.tar.gz is damaged or incomplete: copy the ZIP again"
say "Loading images (takes a minute) ..."
docker load -q -i images.tar.gz >/dev/null || die "loading the images failed (disk full?)"

if [ ! -f .env ]; then
  umask 077
  trap 'rm -f .env.new .env.tmp' EXIT
  cp env.template .env.new
  set_value COMPANY_NAME "$COMPANY"
  set_value ADMIN_EMAIL "$EMAIL"
  set_value SMTP_ADMIN_EMAIL "$EMAIL"
  set_value SITE_URL "http://$ADDRESS:$WEB_PORT"
  set_value API_EXTERNAL_URL "http://$ADDRESS:$API_PORT"
  set_value WEB_PORT "$WEB_PORT"
  set_value GATEWAY_PORT "$API_PORT"
  # Secrets are generated inside a container without network; nothing is printed.
  docker run --rm -i --network none --entrypoint bash "monisys/bootstrap:$VERSION" -c \
    'set -e; umask 077; cat > /tmp/env; ENV_FILE=/tmp/env /bootstrap/scripts/generate-secrets.sh >/dev/null; cat /tmp/env' \
    < .env.new > .env.tmp || die "generating the secrets failed"
  for k in ADMIN_PASSWORD POSTGRES_PASSWORD JWT_SECRET ANON_KEY SERVICE_ROLE_KEY SECRET_KEY_BASE CRON_SECRET INFRA_LOG_SECRET POLICY_SIGNING_KEY POLICY_SIGNING_PUBLIC_KEY; do
    grep -Eq "^$k=.+" .env.tmp || die "generating the secrets failed ($k is empty)"
  done
  chmod 600 .env.tmp
  mv .env.tmp .env
  say "Settings written to $(pwd)/.env (keep a copy somewhere safe)."
else
  say "Using the existing .env."
  # Settings added by later versions: generated once, never overwritten, never printed.
  if ! grep -Eq '^INFRA_LOG_SECRET=.{32,}' .env; then
    s=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
    [ "${#s}" -eq 48 ] || die "generating INFRA_LOG_SECRET failed"
    umask 077
    { grep -v '^INFRA_LOG_SECRET=' .env; printf 'INFRA_LOG_SECRET=%s\n' "$s"; } > .env.tmp || die "updating .env failed"
    chmod 600 .env.tmp && mv .env.tmp .env || die "updating .env failed"
    unset s
    say "Added INFRA_LOG_SECRET to .env (System Status infrastructure logs)."
  fi
fi
docker compose config -q || die "a setting in .env is missing or wrong (see env.template)"

if [ "$START" = 0 ]; then say "Ready. Start with: docker compose up -d"; exit 0; fi

# ---- Start: the database migrations run by themselves, before the console starts
say "Starting; the first start prepares the database (about a minute) ..."
if ! docker compose up -d; then
  docker compose logs --tail 15 bootstrap >&2 || true
  die "MoniSys did not start. The lines above say why; fix it and run this again."
fi

# The console proxies the API, so this also checks the gateway and the sign-in service.
tries=0
until docker compose exec -T web wget -qO /dev/null http://127.0.0.1/auth/v1/health 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -lt 45 ] || die "started, but sign-in does not answer yet. See: docker compose ps"
  sleep 2
done

value() { grep -E "^$1=" .env | head -n 1 | cut -d= -f2-; }
say ""
say "MoniSys $VERSION is running."
say "  Console:          $(value SITE_URL)"
say "  Sign in as:       $(value ADMIN_EMAIL)"
say "  First password:   ADMIN_PASSWORD in $(pwd)/.env"
say "  Agents send to:   $(value API_EXTERNAL_URL)"
