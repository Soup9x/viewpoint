#!/usr/bin/env bash
# Makes the one-file installer from the last commit. Uncommitted changes are left out.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(realpath -m "${1:-viewpoint-install.sh}")
version="$(git show HEAD:package.json | sed -n 's/.*"version": "\(.*\)".*/\1/p')-$(git rev-parse --short=7 HEAD)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/src" "$work/image/app"
git archive HEAD | tar -x -C "$work/src"
(
  cd "$work/src"
  npm ci --no-audit --no-fund
  npm run build
  npm prune --omit=dev --no-audit --no-fund
) >&2
if find "$work/src/node_modules" -name '*.node' | grep -q .; then
  echo 'A dependency has a compiled part, which would only run on this kind of machine.' >&2
  exit 1
fi
cp "$work/src/deploy/Dockerfile" "$work/image/"
mkdir "$work/image/app/src"
cp -r "$work/src/"{package.json,dist,node_modules} "$work/image/app/"
cp -r "$work/src/src/"{server,shared} "$work/image/app/src/"

# Lets the server console say which version this is, and compare it with GitHub.
printf '{"version":"%s","commit":"%s","builtAt":"%s"}\n' "$version" "$(git rev-parse HEAD)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$work/image/app/build.json"

tar -C "$work/image" --owner=0 --group=0 --numeric-owner -czf "$work/app.tar.gz" Dockerfile app
sum=$(sha256sum "$work/app.tar.gz" | cut -d' ' -f1)
sed -e "s/@VERSION@/$version/" -e "s/@CHECKSUM@/$sum/" "$work/src/deploy/install.sh" >"$out"
base64 "$work/app.tar.gz" >>"$out"
echo "$out ($version)"
