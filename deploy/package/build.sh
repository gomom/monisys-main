#!/usr/bin/env bash
# Builds the install package: images tagged with deploy/package/VERSION, then
# release/monisys-<version>.zip. Never touches the ":latest" images of a running installation.
#   deploy/package/build.sh [--zip-only]     (--zip-only: reuse the images already built)
set -euo pipefail
cd "$(dirname "$0")/../.."

VERSION=$(cat deploy/package/VERSION)
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad version: $VERSION" >&2; exit 1; }
command -v zip >/dev/null || { echo "zip is required" >&2; exit 1; }
PLATFORM=linux/amd64
OWN=(db functions gateway web bootstrap logship)
mapfile -t THIRD < <(sed -nE 's/^ +image: ([^ @]+)$/\1/p' deploy/package/docker-compose.yml | sort -u)

if [[ "${1:-}" != --zip-only ]]; then
  for i in "${OWN[@]}"; do
    echo "== building monisys/$i:$VERSION"
    docker build --quiet --platform "$PLATFORM" -f "deploy/$i/Dockerfile" -t "monisys/$i:$VERSION" \
      --label "org.opencontainers.image.title=monisys-$i" --label "org.opencontainers.image.version=$VERSION" .
  done
  for i in "${THIRD[@]}"; do
    docker image inspect "$i" >/dev/null 2>&1 || docker pull --quiet --platform "$PLATFORM" "$i"
  done
fi

out="$PWD/release"; mkdir -p "$out"
stage=$(mktemp -d "$out/.build.XXXXXX"); trap 'rm -rf "$stage"' EXIT
dir="$stage/monisys-$VERSION"; mkdir -p "$dir/caddy" "$dir/scripts"
for f in docker-compose.yml README.md; do sed "s/@VERSION@/$VERSION/g" "deploy/package/$f" > "$dir/$f"; done
cp deploy/package/{VERSION,env.template,CHANGES.md} "$dir/"
cp deploy/caddy/Caddyfile "$dir/caddy/"
install -m 755 deploy/package/install.sh "$dir/install.sh"
install -m 755 deploy/scripts/set-address.sh "$dir/scripts/"

echo "== saving images"
images=("${THIRD[@]}"); for i in "${OWN[@]}"; do images+=("monisys/$i:$VERSION"); done
docker save --platform "$PLATFORM" "${images[@]}" | gzip -6 > "$dir/images.tar.gz"
( cd "$dir" && sha256sum images.tar.gz > images.sha256 )

# A package must never carry a real secret.
if find "$dir" -name '.env*' | grep -q . || grep -rEq '^(POSTGRES_PASSWORD|JWT_SECRET|SERVICE_ROLE_KEY|ADMIN_PASSWORD)=.' "$dir" --exclude=images.tar.gz; then
  echo "refusing: a secret is in the package" >&2; exit 1
fi

zip="$out/monisys-$VERSION.zip"; rm -f "$zip.part"
( cd "$stage" && zip -q -r -n .gz "$zip.part" "monisys-$VERSION" )
mv "$zip.part" "$zip"
( cd "$out" && sha256sum "monisys-$VERSION.zip" > "monisys-$VERSION.zip.sha256" )
ls -lh "$zip"
