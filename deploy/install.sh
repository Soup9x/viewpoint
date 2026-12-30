#!/usr/bin/env bash
# Installs or updates Viewpoint on a Linux server that already has Docker.
#
#   bash viewpoint-install.sh               install, or update and keep all data
#   bash viewpoint-install.sh --port 9000   use a specific port
#   bash viewpoint-install.sh --uninstall   remove the app, keep its data
#
# The app's code is packed at the end of this file, so no GitHub sign-in is needed.
set -Eeuo pipefail

NAME=viewpoint
VOLUME=viewpoint-data
VERSION='@VERSION@'
CHECKSUM='@CHECKSUM@'
IMAGE="viewpoint:$VERSION"

say() { printf '\n%s\n' "$*"; }
die() { printf '\nViewpoint was not installed: %s\n' "$*" >&2; exit 1; }

port='' uninstall=''
while [ $# -gt 0 ]; do
  case "$1" in
    --port) [ $# -ge 2 ] || die 'give a number after --port.'; port=$2; shift 2 ;;
    --uninstall) uninstall=1; shift ;;
    *) die "unknown option $1. Use --port or --uninstall." ;;
  esac
done
if [ -n "$port" ]; then
  [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && [ "$port" -le 65535 ] || die "$port is not a valid port."
fi

command -v docker >/dev/null || die 'Docker is not installed on this machine.'
DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then
  if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null; then
    say 'Docker needs administrator rights here, so you may be asked for your password.'
    DOCKER=(sudo docker)
  fi
  "${DOCKER[@]}" info >/dev/null 2>&1 || die "Docker is installed but not answering. Try: sudo systemctl start docker"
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
sed '1,/^#__APP__$/d' "$0" | base64 -d >"$work/app.tar.gz" 2>/dev/null || die 'this file is damaged. Copy it to the server again.'
[ "$(sha256sum "$work/app.tar.gz" | cut -d' ' -f1)" = "$CHECKSUM" ] || die 'this file is damaged. Copy it to the server again.'

say "Building Viewpoint $VERSION. The first time also downloads Node.js."
if ! d build -t "$IMAGE" - <"$work/app.tar.gz" >"$work/build.log" 2>&1; then
  tail -n 25 "$work/build.log" >&2
  die 'the build failed. The server needs internet access to Docker Hub the first time. Anything already running was left alone.'
fi

ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n1 || true)
[ -n "$ip" ] || ip=$(hostname -I 2>/dev/null | cut -d' ' -f1 || true)
# The certificate has to name the server's addresses.
hosts=$({ echo "$ip"; hostname; hostname -I; } 2>/dev/null | tr -s ' \n' ',,' || true)

tz=$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || true)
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
    --log-opt max-size=10m --log-opt max-file=3 \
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
  d logs --tail 20 "$NAME" >&2 || true
  if exists "$NAME-previous"; then
    d rm -f "$NAME" >/dev/null 2>&1 || true
    if [ -n "$backup" ]; then
      in_data 'const fs = require("node:fs"); for (const x of ["", "-wal", "-shm"]) fs.rmSync("/data/viewpoint.db" + x, { force: true }); fs.copyFileSync(process.argv[1], "/data/viewpoint.db")' "$backup"
    fi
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
echo 'Keep this port on your own network. Never forward it from the internet.'
exit 0
#__APP__
