#!/usr/bin/env bash
# Proves the install package on a clean, offline "server": a Docker-in-Docker container with its own
# empty image store, on a network without internet. Nothing of this host's Docker is used or changed,
# apart from the container, volume and network named monisys-pkgtest (removed at the end unless KEEP=1).
#   deploy/package/test-install.sh [release/monisys-x.y.z.zip]
# Needs on this host: docker (image docker:28-dind), curl, jq, bsdtar or unzip.
set -uo pipefail
cd "$(dirname "$0")/../.."
VERSION=$(cat deploy/package/VERSION)
ZIP=$(realpath "${1:-release/monisys-$VERSION.zip}")
N=monisys-pkgtest
MAIL=admin@example.com CO='Fresh & Co شركة'
pass=0 fail=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS  $1"; pass=$((pass+1)); else echo "FAIL  $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
T=$(mktemp -d)
clean() { docker rm -f $N >/dev/null 2>&1; docker volume rm $N >/dev/null 2>&1; docker network rm $N >/dev/null 2>&1; }
trap 'rm -rf "$T"; [[ "${KEEP:-}" == 1 ]] || clean' EXIT
clean
docker network create --internal $N >/dev/null
docker run -d --privileged --name $N --network $N -v $N:/var/lib/docker -e DOCKER_TLS_CERTDIR= docker:28-dind >/dev/null || exit 1
srv() { docker exec -i $N sh -c "$1"; }                       # on the server
D=/root/monisys-$VERSION
at() { srv "cd $D && $1"; }                                    # in the install folder
sql() { at "docker compose exec -T db psql -U supabase_admin -d postgres -qtA" <<<"$1"; }
for _ in $(seq 60); do srv 'docker info' >/dev/null 2>&1 && break; sleep 1; done
check "the server starts with no images" "$(srv 'docker images -q | wc -l')" 0
check "and has no internet" "$(srv 'wget -T 5 -qO- https://esm.sh >/dev/null 2>&1; echo $?' | grep -c '^0$')" 0

srv 'cat > /root/p.zip' < "$ZIP"; srv "cd /root && unzip -q p.zip && rm p.zip"
check "no .env in the ZIP" "$(at 'ls -a | grep -c "^.env$"')" 0
check "bad values are refused" "$(for a in "--address http://x --company A --admin-email a@b.co" "--address x --company A --admin-email nope" "--address x --company 'a\$b' --admin-email a@b.co" "--address x --company A --admin-email a@b.co --web-port 8000" "--nope"; do at "sh install.sh $a >/dev/null 2>&1; echo -n \$?"; done; at 'ls -a | grep -c "^.env"')" "111120"

IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $N)
start=$SECONDS
at "sh install.sh --address $IP --company '$CO' --admin-email $MAIL" > "$T/install" 2>&1; rc=$?
tail -7 "$T/install"
check "install.sh finishes ($((SECONDS-start)) s)" "$rc" 0
PW=$(at "grep ^ADMIN_PASSWORD= .env" | cut -d= -f2-); ANON=$(at "grep ^ANON_KEY= .env" | cut -d= -f2-)
SECRETS=$(at "grep -E '^(ADMIN_PASSWORD|POSTGRES_PASSWORD|JWT_SECRET|SERVICE_ROLE_KEY|CRON_SECRET|INFRA_LOG_SECRET)=' .env" | cut -d= -f2-)
check "the installer prints no secret" "$(grep -cFf <(printf '%s\n' "$SECRETS") "$T/install")" 0
check ".env is private" "$(at 'stat -c %a .env')" 600
check "all images are this version" "$(at "docker compose ps -a --format '{{.Image}}'" | grep '^monisys/' | grep -cv ":$VERSION\$")" 0
check "only web and API are published" "$(at "docker compose ps --format '{{.Ports}}'" | grep -oE '0\.0\.0\.0:[0-9]+' | sort -u | tr '\n' ' ')" "0.0.0.0:3000 0.0.0.0:8000 "
check "every migration was applied" "$(sql 'select count(*) from supabase_migrations.schema_migrations')" "$(ls supabase/migrations/*.sql | wc -l)"
check "one company: the default, Enterprise, active" "$(sql "select string_agg(c.name||'|'||c.is_default||'|'||l.plan||'|'||l.status, ';') from companies c join licenses l on l.company_id=c.id")" "$CO|true|enterprise|active"
check "branding carries its name" "$(sql 'select string_agg(company_name, chr(59)) from branding')" "$CO"

W=http://$IP:3000 A=http://$IP:8000 J='content-type: application/json'
code() { curl -s -m 40 -o "$T/b" -w '%{http_code}' "$@"; }
login() { curl -s -m 20 "$W/auth/v1/token?grant_type=password" -H "apikey: $ANON" -H "$J" -d "{\"email\":\"$1\",\"password\":\"$2\"}" | jq -r '.access_token // empty'; }
api() { code -X "$2" "$W/$3" -H "apikey: $ANON" -H "authorization: Bearer $1" -H "$J" -H 'prefer: return=representation' ${4:+--data "$4"}; }
check "the console opens" "$(code "$W/")$(code "$W/admin/companies")" 200200
check "the API answers" "$(code "$A/health")" 200
OP=$(login $MAIL "$PW"); check "the administrator signs in" "$([[ -n "$OP" ]] && echo yes)" yes
check "a wrong password is refused" "$(login $MAIL wrong-password-1)" ""
C1=$(sql 'select id from companies')

# ---- Device subscription
key() { # token, company -> agent key, created the way the console does
  local k; k="msk_$(head -c 32 /dev/urandom | base64 -w0 | tr '+/' '-_' | tr -d '=')"
  [[ $(api "$1" POST rest/v1/agent_keys "{\"company_id\":\"$2\",\"name\":\"t\",\"key_prefix\":\"${k:0:8}\",\"key_hash\":\"$(printf %s "$k" | sha256sum | cut -d' ' -f1)\"}") == 201 ]] && echo "$k"
}
reg() { code -X POST "$A/functions/v1/agent-ingest" -H "x-api-key: $1" -H "$J" -d "{\"device_id\":\"$2\",\"username\":\"u\",\"events\":[{\"type\":\"app\",\"ts\":$(date +%s),\"data\":{\"app\":\"T\"}}]}"; }
K1=$(key "$OP" "$C1")
check "a device registers (functions work offline)" "$(reg "$K1" pc-1)" 200
check "operator lowers the limit to 2" "$(api "$OP" PATCH "rest/v1/licenses?company_id=eq.$C1" '{"max_devices":2}')" 200
check "at the limit: accepted; over it: refused" "$(reg "$K1" pc-2)$(reg "$K1" pc-3)" 200402
check "with a clear reason" "$(jq -r .code "$T/b")" device_limit; jq -r .error "$T/b"
check "registered devices keep working" "$(reg "$K1" pc-1)" 200
check "removing one frees a place" "$(api "$OP" DELETE "rest/v1/devices?device_id=eq.pc-2")$(reg "$K1" pc-3)" 200200

# ---- Second company
check "operator adds a company" "$(api "$OP" POST rest/v1/rpc/platform_create_company '{"_name":"Second Co"}')" 200; C2=$(jq -r . "$T/b")
P2="Pk-$(head -c 12 /dev/urandom | base64 | tr -dc A-Za-z0-9)9a"
check "and its administrator" "$(api "$OP" POST functions/v1/admin-create-user "{\"email\":\"second@example.com\",\"password\":\"$P2\",\"role\":\"admin\",\"company_id\":\"$C2\"}")" 200
T2=$(login second@example.com "$P2"); check "who signs in" "$([[ -n "$T2" ]] && echo yes)" yes
K2=$(key "$T2" "$C2"); check "the same device id registers there too" "$(reg "$K2" pc-1)" 200
check "each sees only its own devices" "$(api "$T2" GET 'rest/v1/devices?select=company_id' >/dev/null; jq -r '[.[].company_id]|unique|join(",")' "$T/b")|$(api "$OP" GET 'rest/v1/devices?select=company_id' >/dev/null; jq -r '[.[].company_id]|unique|join(",")' "$T/b")" "$C2|$C1"
check "its administrator cannot make a key for the first company" "$(key "$T2" "$C1")" ""

# ---- Scheduler, re-run, restart
for _ in $(seq 45); do [[ -n "$(sql "select 1 from retention_runs limit 1" 2>/dev/null)" ]] && break; sleep 10; done
check "the scheduler ran retention" "$(at 'docker compose logs scheduler' | grep -c 'retention-run: {"status":"success"')" 1
check "and had no errors" "$(at 'docker compose logs scheduler' | grep -cE 'HTTP|failed:|ERROR')" 0
slow() { # $1: marker; a 1.2 s statement must reach System Status within 60 s, without its values
  local n=0
  sql "select pg_sleep(1.2), '$1'" >/dev/null
  for _ in $(seq 30); do n=$(sql "select count(*) from system_logs where module='infra.db.slow' and message like '%pg_sleep(?), ?%'"); [[ "$n" != 0 ]] && break; sleep 2; done
  [[ "$n" != 0 && "$(sql "select count(*) from system_logs where message like '%$1%'")" == 0 ]] && echo yes || echo no
}
check "logship runs" "$(at "docker compose ps --format '{{.Service}} {{.State}}'" | grep -c '^logship running')" 1
check "a slow statement reaches System Status (value removed)" "$(slow qq-first)" yes
sql "update companies set name='Renamed Co' where is_default" >/dev/null
check "install.sh again: options refused" "$(at 'sh install.sh --address 1.2.3.4 >/dev/null 2>&1; echo $?')" 1
at "sed -i '/^INFRA_LOG_SECRET=/d' .env"   # as an .env from 1.1.x
check "install.sh again: works" "$(at 'sh install.sh >/dev/null 2>&1; echo $?')" 0
check "an older .env gets INFRA_LOG_SECRET, still private" "$(at "grep -cE '^INFRA_LOG_SECRET=[0-9a-f]{48}$' .env; stat -c %a .env" | tr '\n' ' ')" "1 600 "
sql "delete from system_logs where module='infra.db.slow'" >/dev/null
check "and logship works with it" "$(slow qq-second)" yes
check "migrations were not repeated" "$(at 'docker compose logs bootstrap' | grep -c 'migrations: 0 applied')" 1
check "a renamed default company is not duplicated" "$(sql "select string_agg(name, ',' order by name) from companies")" "Renamed Co,Second Co"
check "without .env over existing data: refused" "$(at 'mv .env x; sh install.sh 2>&1 | grep -c "already exists"; ls -a | grep -c "^.env$"; mv x .env' | tr '\n' ' ')" "1 0 "
docker restart -t 30 $N >/dev/null
up() { for _ in $(seq 60); do [[ $(code "$W/auth/v1/health" -H "apikey: $ANON") == 200 ]] && break; sleep 2; done; }
IP2=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $N); W=http://$IP2:3000 A=http://$IP2:8000
up; sleep 5; check "everything returns after a server restart" "$([[ -n "$(login $MAIL "$PW")" ]] && echo yes)$(reg "$K1" pc-1)" yes200

# ---- The README's backup and restore, onto a wiped server
SRK=$(at "grep ^SERVICE_ROLE_KEY= .env" | cut -d= -f2-)
shot() { code "$W/storage/v1/object/authenticated/screenshots/$C1/pc-1/restore.jpg" -H "apikey: $SRK" -H "authorization: Bearer $SRK"; }
printf 'not really a jpeg' > "$T/shot"
check "a screenshot is stored" "$(code -X POST "$W/storage/v1/object/screenshots/$C1/pc-1/restore.jpg" -H "apikey: $SRK" -H "authorization: Bearer $SRK" -H 'content-type: image/jpeg' --data-binary @"$T/shot")$(shot)" 200200
at 'docker compose stop' >/dev/null 2>&1
block() { sed -n "/^## $1/,/^## /p" <(at 'cat README.md') | grep '^for v in'; }
at "$(block 'Back up')"; check "backup files are written" "$(at 'ls *.tgz | wc -l')" 3
at 'docker compose down -v' >/dev/null 2>&1; check "server wiped" "$(srv 'docker volume ls -q | wc -l')" 0
at 'sh install.sh --no-start' >/dev/null 2>&1
at 'docker compose up --no-start' >/dev/null 2>&1
at "$(block 'Move an installation')"; check "restore and start" "$(at 'sh install.sh >/dev/null 2>&1; echo $?')" 0
up; check "the data is back" "$(sql "select (select string_agg(name, ',' order by name) from companies)||'|'||(select count(*) from devices)")" "Renamed Co,Second Co|3"
check "the screenshot opens again" "$(shot)$(cmp -s "$T/b" "$T/shot" && echo same)" 200same
check "sign-in and agents work" "$([[ -n "$(login second@example.com "$P2")" ]] && echo yes)$(reg "$K2" pc-1)" yes200
echo "package smoke: $pass passed, $fail failed"
[[ "${KEEP:-}" == 1 ]] && echo "kept: console at $W"
[[ $fail -eq 0 ]]
