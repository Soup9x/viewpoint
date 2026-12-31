#!/usr/bin/env bash
# Installs or updates Viewpoint on a Linux server. Installs Docker first if it's missing.
#
#   bash viewpoint-install.sh               install, or update and keep all data
#   bash viewpoint-install.sh --port 9000   use a specific port
#   bash viewpoint-install.sh --ref NAME    install a branch, tag or commit from GitHub instead of main
#   bash viewpoint-install.sh --uninstall   remove the app, keep its data
#
# Straight from GitHub, this downloads the newest code and builds it in a throwaway container, so the server
# never needs Node.js. In a copy made by package.sh, the finished app is packed at the end of this file instead.
set -Eeuo pipefail
# The app runs as an ordinary user, who has to be able to read the files made here.
umask 022

NAME=viewpoint
VOLUME=viewpoint-data
VERSION='@VERSION@'
CHECKSUM='@CHECKSUM@'
REPO=Soup9x/viewpoint

say() { printf '\n%s\n' "$*"; }
die() { printf '\nViewpoint was not installed: %s\n' "$*" >&2; exit 1; }

port='' uninstall='' ref=''
while [ $# -gt 0 ]; do
  case "$1" in
    --port) [ $# -ge 2 ] || die 'give a number after --port.'; port=$2; shift 2 ;;
    --ref) [ $# -ge 2 ] || die 'give a branch, tag or commit after --ref.'; ref=$2; shift 2 ;;
    --uninstall) uninstall=1; shift ;;
    *) die "unknown option $1. Use --port, --ref or --uninstall." ;;
  esac
done
if [ -n "$port" ]; then
  [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && [ "$port" -le 65535 ] || die "$port is not a valid port."
fi

packed=1
[[ $VERSION != @* ]] || packed=''
# Piped into bash, Docker would swallow the rest of this script, and a packed app couldn't be found.
[ -f "$0" ] || die 'save this script to a file first, then run it with: bash viewpoint-install.sh'
if [ -n "$ref" ]; then
  [ -z "$packed" ] || die 'this installer already has one version packed inside, so --ref does nothing here.'
  [[ $ref =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ && $ref != *..* ]] || die "$ref is not a valid branch, tag or commit."
fi

as_root() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; return; fi
  command -v sudo >/dev/null || die 'this needs administrator rights. Run it again as root.'
  sudo "$@"
}
start_docker() {
  if [ -d /run/systemd/system ]; then as_root systemctl enable --now docker; else as_root service docker start; fi
}
if ! command -v docker >/dev/null; then
  [ -z "$uninstall" ] || die 'Docker is not installed on this machine, so there is nothing to remove.'
  command -v apt-get >/dev/null || die 'Docker is missing, and this script can only add it on Ubuntu or Debian. Install it from https://docs.docker.com/engine/install/ and run this again.'
  say "Docker is missing, so it's being installed from this system's own packages. You may be asked for your password."
  as_root apt-get update -q
  as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker.io || die 'Docker could not be installed. See the messages above.'
  start_docker || true
fi

DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then
  if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null; then
    say 'Docker needs administrator rights here, so you may be asked for your password.'
    DOCKER=(sudo docker)
  fi
  answers() { "${DOCKER[@]}" info >/dev/null 2>&1; }
  if ! answers; then
    start_docker >/dev/null 2>&1 || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do if answers; then break; fi; sleep 1; done
    answers || die 'Docker is installed but not answering. See why with: sudo journalctl -u docker -n 50'
  fi
fi
d() { "${DOCKER[@]}" "$@"; }
exists() { d container inspect "$1" >/dev/null 2>&1; }
running() { [ "$(d container inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = true ]; }

# Never touch a container called "viewpoint" that this script didn't make.
for c in "$NAME" "$NAME-previous"; do
  if exists "$c" && [ "$(d container inspect -f '{{index .Config.Labels "com.havron.viewpoint"}}' "$c")" != 1 ]; then
    die "a different container named $c already exists. Rename or remove it first."
  fi
done

if [ -n "$uninstall" ]; then
  for c in "$NAME" "$NAME-previous"; do
    if exists "$c"; then d stop "$c" >/dev/null; d rm "$c" >/dev/null; fi
  done
  say "Viewpoint is removed. Its data is still in the Docker volume $VOLUME, and installing again picks it up."
  echo "To erase the data for good: docker volume rm $VOLUME"
  exit 0
fi

# An update that was cut off leaves only the previous copy. Put it back before starting over.
if exists "$NAME-previous"; then
  if exists "$NAME"; then d rm -f "$NAME-previous" >/dev/null; else d rename "$NAME-previous" "$NAME"; fi
fi

current=''
if exists "$NAME"; then
  current=$(d container inspect -f '{{index .Config.Labels "com.havron.viewpoint.port"}}' "$NAME")
fi

published=$(d ps --format '{{.Ports}}')
in_use() {
  [ "$1" = "$current" ] && running "$NAME" && return 1
  grep -qE "(^|[^0-9])$1->" <<<"$published" && return 0
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && return 0
  command -v ss >/dev/null && [ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]
}
if [ -n "$port" ]; then
  if in_use "$port"; then die "port $port is already used by something else. Pick another with --port."; fi
elif [ -n "$current" ]; then
  port=$current
else
  for p in $(seq 8080 8099); do
    if ! in_use "$p"; then port=$p; break; fi
  done
  [ -n "$port" ] || die 'ports 8080 to 8099 are all taken. Pick another with --port.'
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# A full disk would stop the update halfway, and the TVs with it.
space=$(df -Pk "$(d info -f '{{.DockerRootDir}}')" 2>/dev/null | awk 'NR == 2 { print $4 }' || true)
if [[ $space =~ ^[0-9]+$ ]] && [ "$space" -lt 2000000 ]; then die 'the server has less than 2 GB free for Docker. Make room first.'; fi

# Some networks check encrypted traffic and re-sign it with their own certificate. If this server was told to
# trust one, the app needs it too, or nothing it asks the internet for would work.
cat /usr/local/share/ca-certificates/{,*/}*.crt /etc/pki/ca-trust/source/anchors/* 2>/dev/null | awk 1 >"$work/host-ca.crt" || true

quietly() { "$@" 2>>"$work/build.log"; }
build_failed() {
  local kept
  kept=$(mktemp /tmp/viewpoint-build-XXXXXX.log)
  cp "$work/build.log" "$kept"
  tail -n 25 "$kept" >&2
  die "$1 Anything already running was left alone. The whole log is in $kept"
}

if [ -n "$packed" ]; then
  damaged='this file is damaged. Copy it to the server again.'
  sed '1,/^#__APP__$/d' "$0" | base64 -d >"$work/app.tar.gz" 2>/dev/null || die "$damaged"
  [ "$(sha256sum "$work/app.tar.gz" | cut -d' ' -f1)" = "$CHECKSUM" ] || die "$damaged"
else
  mkdir "$work/src"
  here=$(cd "$(dirname "$0")/.." && pwd)
  if [ -z "$ref" ] && [ -e "$here/.git" ] && [ -f "$here/deploy/build-app.sh" ]; then
    say 'Using the last commit in this folder.'
    in_git() { git -c safe.directory="$here" -C "$here" "$@"; }
    commit=$(in_git rev-parse HEAD)
    in_git archive HEAD | tar -x -C "$work/src"
  else
    say "Downloading Viewpoint from GitHub (${ref:-main})."
    command -v curl >/dev/null || die 'curl is missing. Install it with: sudo apt-get install curl'
    commit=$(quietly curl -fsSL -H 'Accept: application/vnd.github.sha' "https://api.github.com/repos/$REPO/commits/${ref:-main}") ||
      build_failed "GitHub didn't answer, or it has no ${ref:-main}."
    [[ $commit =~ ^[0-9a-f]{40}$ ]] || die "GitHub's answer didn't make sense. Try again later."
    quietly curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$commit" | quietly tar -xz --strip-components=1 -C "$work/src" ||
      build_failed 'the download did not finish.'
    [ -f "$work/src/deploy/build-app.sh" ] || die "that version is too old for this installer."
  fi
  VERSION="$(sed -n 's/.*"version": "\(.*\)".*/\1/p' "$work/src/package.json")-${commit:0:7}"

  say "Preparing Viewpoint $VERSION. This takes a few minutes the first time."
  node_image=$(sed -n 's/^FROM //p' "$work/src/deploy/Dockerfile")
  cp "$work/host-ca.crt" "$work/src/host-ca.crt"
  through=()
  for v in HTTPS_PROXY HTTP_PROXY NO_PROXY https_proxy http_proxy no_proxy; do
    if [ -n "${!v:-}" ]; then through+=(-e "$v=${!v}"); fi
  done
  if [ -s "$work/host-ca.crt" ]; then through+=(-e NODE_EXTRA_CA_CERTS=/tmp/src/host-ca.crt); fi
  # Dependencies come from the internet, so they're fetched by an ordinary user in a container that can't see the server's files.
  tar -C "$work/src" -cf - . | d run --rm -i --user node --network host --cap-drop ALL --security-opt no-new-privileges \
    ${through[@]+"${through[@]}"} "$node_image" \
    bash -c 'mkdir /tmp/src && tar -x -C /tmp/src && exec bash /tmp/src/deploy/build-app.sh /tmp/src "$1" "$2"' _ "$VERSION" "$commit" \
    >"$work/app.tar.gz" 2>>"$work/build.log" ||
    build_failed 'the app could not be prepared. The server needs internet access to Docker Hub and npm.'
fi
IMAGE="viewpoint:$VERSION"

say "Building Viewpoint $VERSION. The first time also downloads Node.js."
mkdir "$work/image"
tar -xz -C "$work/image" -f "$work/app.tar.gz"
if [ -s "$work/host-ca.crt" ]; then
  cp "$work/host-ca.crt" "$work/image/"
  printf 'COPY host-ca.crt /etc/viewpoint/host-ca.crt\nENV NODE_EXTRA_CA_CERTS=/etc/viewpoint/host-ca.crt\n' >>"$work/image/Dockerfile"
fi
# Picks up Node.js security fixes. Without internet, the copy already here is used.
d pull -q "$(sed -n 's/^FROM //p' "$work/image/Dockerfile")" >>"$work/build.log" 2>&1 || true
if ! tar -C "$work/image" --owner=0 --group=0 --numeric-owner -cf - . | d build -t "$IMAGE" - >>"$work/build.log" 2>&1; then
  build_failed 'the build failed. The server needs internet access to Docker Hub the first time.'
fi

ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n1 || true)
[ -n "$ip" ] || ip=$(hostname -I 2>/dev/null | cut -d' ' -f1 || true)
# The certificate has to name the server's addresses.
hosts=$({ echo "$ip"; hostname; hostname -I; } 2>/dev/null | tr -s ' \n' ',,' || true)

tz=$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || true)
# Without a limit, Docker's log can fill the disk. If this server sends its logs somewhere else, leave that as it is.
logs=()
case "$(d info -f '{{.LoggingDriver}}')" in json-file | local) logs=(--log-opt max-size=10m --log-opt max-file=3) ;; esac
# Shares the server's own network. Waking a sleeping TV is a broadcast, which can't leave Docker's private one.
# Linux keeps ports below 1024 for root. For those the container starts as root just long enough to become
# the ordinary user, keeping only the right to open such a port.
start() {
  local low=() run=()
  if [ "$port" -lt 1024 ]; then
    local as_node='setpriv --reuid node --regid node --clear-groups'
    low=(--user root --cap-add NET_BIND_SERVICE --cap-add SETUID --cap-add SETGID --health-cmd "$as_node node src/server/health.ts")
    run=($as_node --inh-caps=-all,+net_bind_service --ambient-caps=-all,+net_bind_service
      node --disable-warning=ExperimentalWarning src/server/main.ts --lan)
  fi
  d run -d --name "$NAME" --init --restart unless-stopped \
    --label com.havron.viewpoint=1 --label "com.havron.viewpoint.port=$port" \
    --network host -e "PORT=$port" -v "$VOLUME:/data" -e "TZ=${tz:-UTC}" -e "VIEWPOINT_HOSTS=$hosts" \
    --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges ${low[@]+"${low[@]}"} \
    ${logs[@]+"${logs[@]}"} \
    "$IMAGE" ${run[@]+"${run[@]}"} >/dev/null
}
healthy() {
  local i
  for i in $(seq 1 30); do
    if d exec -u node "$NAME" node src/server/health.ts >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}
in_data() { d run --rm -i --network none -v "$VOLUME:/data" "$IMAGE" node --disable-warning=ExperimentalWarning -e "$1" "${@:2}"; }

backup=''
rollback() {
  trap - ERR INT TERM
  say 'The new version did not start.'
  local last
  last=$(d logs --tail 40 "$NAME" 2>&1 || true)
  printf '%s\n' "$last" >&2
  if exists "$NAME-previous"; then
    d rm -f "$NAME" >/dev/null 2>&1 || true
    if [ -n "$backup" ]; then
      in_data 'const fs = require("node:fs"); for (const x of ["", "-wal", "-shm"]) fs.rmSync("/data/viewpoint.db" + x, { force: true }); fs.copyFileSync(process.argv[1], "/data/viewpoint.db")' "$backup"
    fi
    # Admins see it in the server console, which the messages here never reach.
    in_data 'import("/app/src/server/server-log.ts").then(({ ServerLog }) => {
      const log = new ServerLog("/data/logs");
      log.add("error", "The update to version " + process.argv[1] + " did not start, so the previous version was put back", process.argv[2]);
      log.stopped();
    })' "$VERSION" "$last" >/dev/null 2>&1 || true
    d rename "$NAME-previous" "$NAME"
    d start "$NAME" >/dev/null
    die 'the previous version and its data are back in place.'
  fi
  d rm -f "$NAME" >/dev/null 2>&1 || true
  die 'see the messages above.'
}

trap rollback ERR INT TERM
if exists "$NAME"; then
  say 'Updating. Your accounts and settings are kept.'
  d rename "$NAME" "$NAME-previous"
  d stop "$NAME-previous" >/dev/null
  # VACUUM INTO makes one complete copy, even if the app didn't close cleanly. The newest five are kept.
  backup=$(in_data '
    const fs = require("node:fs");
    if (fs.existsSync("/data/viewpoint.db")) {
      const { DatabaseSync } = require("node:sqlite");
      const file = "/data/backup-" + new Date().toISOString().replace(/[:.]/g, "-") + ".db";
      const db = new DatabaseSync("/data/viewpoint.db");
      db.exec("VACUUM INTO \x27" + file + "\x27");
      db.close();
      for (const old of fs.readdirSync("/data").filter((f) => f.startsWith("backup-")).sort().slice(0, -5)) fs.rmSync("/data/" + old);
      console.log(file);
    }')
fi
start
healthy
trap - ERR INT TERM
if exists "$NAME-previous"; then d rm "$NAME-previous" >/dev/null; fi
for old in $(d image ls --filter label=com.havron.viewpoint=1 --format '{{.Repository}}:{{.Tag}}' viewpoint); do
  if [ "$old" != "$IMAGE" ]; then d image rm "$old" >/dev/null 2>&1 || true; fi
done

fingerprint=$(d logs "$NAME" 2>&1 | sed -n 's/.*Certificate fingerprint: *//p' | tail -n1)
code=$(d logs "$NAME" 2>&1 | sed -n 's/.*First-time setup code: *//p' | tail -n1)

say "Viewpoint $VERSION is running."
echo
echo "  Open:        https://${ip:-this-server}:$port"
if [ -n "$code" ]; then echo "  Setup code:  $code"; fi
echo
if grep -qs '^ENABLED=yes' /etc/ufw/ufw.conf; then
  echo "This server's firewall is on. If other devices can't open the address, run: sudo ufw allow $port/tcp"
  echo
fi
echo 'It starts again by itself when the server restarts. Every TV is simulated until you connect a real one in Setup.'
echo
echo 'Your browser will warn you the first time, because the certificate was made on this server.'
echo 'Choose to continue. To stop the warning on a device, sign in, open your name and choose Trust this device.'
echo 'It shows a fingerprint. Only trust it if it matches this one:'
echo "  $fingerprint"
echo
log_command="docker logs -f $NAME"
if [ "${DOCKER[0]}" = sudo ]; then log_command="sudo $log_command"; fi
echo "To watch its log: $log_command"
echo 'Keep this port on your own network. Never forward it from the internet.'
exit 0
#__APP__
