#!/usr/bin/env bash
# Turns a copy of the code into the folder that goes in the Docker image, and writes it out as a .tar.gz.
# Used by package.sh on a computer with Node.js, and by install.sh inside a throwaway Node.js container.
#
#   bash build-app.sh <folder with the code> <version> <commit> > app.tar.gz
set -euo pipefail
src=$1 version=$2 commit=$3
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

(
  cd "$src"
  npm ci --no-audit --no-fund
  npm run build
  npm prune --omit=dev --no-audit --no-fund
) >&2
if find "$src/node_modules" -name '*.node' | grep -q .; then
  echo 'A dependency has a compiled part, which would only run on this kind of machine.' >&2
  exit 1
fi
mkdir -p "$work/app/src"
cp "$src/deploy/Dockerfile" "$work/"
cp -r "$src/"{package.json,dist,node_modules} "$work/app/"
cp -r "$src/src/"{server,shared} "$work/app/src/"

# Lets the server console say which version this is, and compare it with GitHub.
printf '{"version":"%s","commit":"%s","builtAt":"%s"}\n' "$version" "$commit" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$work/app/build.json"

tar -C "$work" --owner=0 --group=0 --numeric-owner -czf - Dockerfile app
