#!/usr/bin/env bash
# Makes the one-file installer from the last commit. Uncommitted changes are left out.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(realpath -m "${1:-viewpoint-install.sh}")
version="$(git show HEAD:package.json | sed -n 's/.*"version": "\(.*\)".*/\1/p')-$(git rev-parse --short=7 HEAD)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir "$work/src"
git archive HEAD | tar -x -C "$work/src"
bash "$work/src/deploy/build-app.sh" "$work/src" "$version" "$(git rev-parse HEAD)" >"$work/app.tar.gz"
sum=$(sha256sum "$work/app.tar.gz" | cut -d' ' -f1)
sed -e "s/@VERSION@/$version/" -e "s/@CHECKSUM@/$sum/" "$work/src/deploy/install.sh" >"$out"
base64 "$work/app.tar.gz" >>"$out"
echo "$out ($version)"
