#!/usr/bin/env bash
# Installs or updates Viewpoint on a Linux server that already has Docker.
#
#   bash viewpoint-install.sh               install, or update and keep all data
#   bash viewpoint-install.sh --port 9000   use a specific port
#   bash viewpoint-install.sh --app-updates off   don't let admins update from the app (on allows it again)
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

port='' uninstall='' app_updates=''
while [ $# -gt 0 ]; do
  case "$1" in
    --port) [ $# -ge 2 ] || die 'give a number after --port.'; port=$2; shift 2 ;;
    --app-updates) [[ ${2:-} =~ ^(on|off)$ ]] || die 'write on or off after --app-updates.'; app_updates=$2; shift 2 ;;
    --uninstall) uninstall=1; shift ;;
    *) die "unknown option $1. Use --port, --app-updates or --uninstall." ;;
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

# ---- Updates from the app ----
# The app runs without any rights on this server, so it can't update itself. It only leaves a note saying which
# version an admin chose. These functions set up a small helper outside the app that waits for that note.
UPDATER=/usr/local/lib/viewpoint/update.sh
UNIT=/etc/systemd/system/viewpoint-update
as_admin() {
  if [ "$(id -u)" -eq 0 ]; then "$@"; elif [ -t 0 ]; then sudo "$@"; else sudo -n "$@"; fi
}
# Written beside the old file and renamed, because the helper may be running this very installer.
put() { as_admin tee "$1.new" >/dev/null && as_admin chmod "$2" "$1.new" && as_admin mv "$1.new" "$1"; }
remove_updater() {
  [ -e "$UPDATER" ] || [ -e "$UNIT.path" ] || return 0
  as_admin systemctl disable --now viewpoint-update.path >/dev/null 2>&1 || true
  as_admin rm -rf "$UNIT.path" "$UNIT.service" "$(dirname "$UPDATER")"
  as_admin systemctl daemon-reload || true
}
set_up_updater() {
  local folder
  [ -d /run/systemd/system ] || return 1
  [ "$(id -u)" -eq 0 ] || command -v sudo >/dev/null || return 1
  folder=$(d volume inspect -f '{{.Mountpoint}}' "$VOLUME") || return 1
  as_admin test -d "$folder" || return 1
  as_admin mkdir -p "$(dirname "$UPDATER")" && updater | put "$UPDATER" 755 || return 1
  put "$UNIT.service" 644 <<UNIT || return 1
[Unit]
Description=Installs the Viewpoint version an admin chose in the app
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
# Where Ubuntu keeps proxy settings, if this network needs one.
EnvironmentFile=-/etc/environment
Environment=HOME=/root PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin
ExecStart=/usr/bin/env bash $UPDATER
UNIT
  put "$UNIT.path" 644 <<UNIT || return 1
[Unit]
Description=Waits for an admin to ask for a Viewpoint update in the app

[Path]
PathExists=$folder/updates/request

[Install]
WantedBy=multi-user.target
UNIT
  as_admin systemctl daemon-reload && as_admin systemctl enable viewpoint-update.path >/dev/null 2>&1 && as_admin systemctl restart viewpoint-update.path
}
updater() {
  cat <<'UPDATER'
#!/usr/bin/env bash
# Installs the Viewpoint version an admin chose on the app's Updates page. Written by viewpoint-install.sh.
#
# It runs as root, and the app it listens to doesn't. So it never opens a file in the app's folder itself, where a
# link could point anywhere on this server. A container does that. It takes nothing from the app but a version, and
# installs it only if it's on Viewpoint's main branch and newer than what's running.
set -Eeuo pipefail
umask 022
URL=https://github.com/Soup9x/viewpoint.git
BRANCH=main
NAME=viewpoint
TOOLS=node:24-bookworm
BUILD=viewpoint-update-build

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
touch "$work/log"

image=$(docker container inspect -f '{{.Image}}' "$NAME")
data() {
  image=$(docker container inspect -f '{{.Image}}' "$NAME" 2>/dev/null) || true
  docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user node \
    -v viewpoint-data:/data "$image" "$@"
}
running() { docker exec -u node "$NAME" node -p 'require("/app/build.json").commit' </dev/null; }

# The note goes first, so a broken one can't start this again and again.
note=$(data sh -c 'head -c 100 /data/updates/request; rm -f /data/updates/request' </dev/null)
[[ $note =~ ^([0-9a-f]{40})\ ([0-9]{13})$ ]] || { echo 'The note from the app makes no sense, so nothing was done.' >&2; exit 1; }
to=${BASH_REMATCH[1]} id=${BASH_REMATCH[2]}

report() {
  tail -c 60000 "$work/log" | data sh -c 'cat >"/data/updates/$1.log"' _ "$id" || true
  echo "$1" | data sh -c 'cat >"/data/updates/$1.state"' _ "$id" || true
}
failed() {
  echo "$1" >>"$work/log"
  cat "$work/log"
  report failed
  exit 1
}
say() { echo "$(date '+%H:%M:%S') $*" >>"$work/log"; }

through=()
for v in HTTPS_PROXY HTTP_PROXY NO_PROXY https_proxy http_proxy no_proxy; do
  if [ -n "${!v:-}" ]; then through+=(-e "$v=${!v}"); fi
done
# A proxy's address may only make sense on this server itself.
if [ ${#through[@]} -gt 0 ]; then through+=(--network host); fi
# Some networks check encrypted traffic and re-sign it with their own certificate, which this server was told to trust.
if compgen -G '/usr/local/share/ca-certificates/*.crt' >/dev/null || compgen -G '/usr/local/share/ca-certificates/*/*.crt' >/dev/null; then
  through+=(-v /etc/ssl/certs/ca-certificates.crt:/ca.crt:ro -e GIT_SSL_CAINFO=/ca.crt -e NODE_EXTRA_CA_CERTS=/ca.crt)
fi
# Git and npm run as an ordinary user in a container that can't see this server's files.
boxed() {
  docker rm -f "$BUILD" >/dev/null 2>&1 || true
  timeout -k 10 15m docker run --rm -i --name "$BUILD" --user node --cap-drop ALL --security-opt no-new-privileges \
    ${through[@]+"${through[@]}"} "$TOOLS" "$@" 2>>"$work/log" || { docker rm -f "$BUILD" >/dev/null 2>&1 || true; return 1; }
}

report download
from=$(running) || failed "Viewpoint isn't running, or wasn't made by the installer, so it can't be compared with GitHub."
[[ $from =~ ^[0-9a-f]{40}$ ]] || failed "This copy of Viewpoint doesn't know which version it is."
space=$(df -Pk "$(docker info -f '{{.DockerRootDir}}')" 2>/dev/null | awk 'NR == 2 { print $4 }' || true)
if [[ $space =~ ^[0-9]+$ ]] && [ "$space" -lt 3000000 ]; then failed 'The server has less than 3 GB free for Docker. Make room first.'; fi

say "Downloading ${to:0:7} from $URL. This server runs ${from:0:7}."
timeout -k 10 15m docker pull -q "$TOOLS" >/dev/null 2>>"$work/log" || say "Couldn't look for a newer $TOOLS. Using the one already here."
boxed bash -c '
  set -e
  git clone -q --single-branch --branch "$2" "$1" /tmp/src
  cd /tmp/src
  git merge-base --is-ancestor "$4" HEAD 2>/dev/null || { echo "That version is not on $2." >&2; exit 1; }
  [ "$3" != "$4" ] && git merge-base --is-ancestor "$3" "$4" || { echo "That version is not newer than the one running." >&2; exit 1; }
  git checkout -q --detach "$4"
  tar -cf - .' _ "$URL" "$BRANCH" "$from" "$to" </dev/null >"$work/src.tar" || failed "The new version couldn't be fetched. Nothing was changed."

report build
say 'Preparing the new version.'
boxed bash -c 'mkdir /tmp/src && cd /tmp/src && tar -x && bash deploy/package.sh /tmp/made.sh >&2 && cat /tmp/made.sh' <"$work/src.tar" >"$work/made.sh" ||
  failed "The new version couldn't be prepared. Nothing was changed."
# Other people's packages ran in that last step. Only the app is taken from it, which stays in its container.
# The part that runs as root here comes straight from Viewpoint's own code.
pick() { tar -xOf "$work/src.tar" "./$1"; }
sed '1,/^#__APP__$/d' "$work/made.sh" >"$work/app"
sum=$(base64 -d <"$work/app" 2>/dev/null | sha256sum | cut -d' ' -f1) || failed "The new version couldn't be read. Nothing was changed."
version="$(pick package.json | sed -n 's/.*"version": "\(.*\)".*/\1/p')-${to:0:7}"
[[ $version =~ ^[0-9A-Za-z.-]+$ ]] || failed "The new version's number makes no sense. Nothing was changed."
pick deploy/install.sh | sed -e "s/@VERSION[@]/$version/" -e "s/@CHECKSUM[@]/$sum/" >"$work/viewpoint-install.sh"
cat "$work/app" >>"$work/viewpoint-install.sh"

report install
say 'Installing.'
bash "$work/viewpoint-install.sh" </dev/null >>"$work/log" 2>&1 || say "The installer stopped with a problem."
[ "$(running 2>/dev/null)" = "$to" ] || failed 'The new version is not running.'
say "Viewpoint $version is running."
cat "$work/log"
report installed
UPDATER
}

# Never touch a container called "viewpoint" that this script didn't make.
for c in "$NAME" "$NAME-previous"; do
  if exists "$c" && [ "$(d container inspect -f '{{index .Config.Labels "com.havron.viewpoint"}}' "$c")" != 1 ]; then
    die "a different container named $c already exists. Rename or remove it first."
  fi
done

if [ -n "$uninstall" ]; then
  remove_updater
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

# "off" is remembered, so a later update doesn't quietly switch it back on.
updates=$(in_data '
  const fs = require("node:fs");
  const dir = "/data/updates", off = dir + "/off";
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(dir + "/helper", { force: true });
  if (process.argv[1] === "on") fs.rmSync(off, { force: true });
  if (process.argv[1] === "off") fs.writeFileSync(off, "");
  console.log(fs.existsSync(off) ? "off" : "on");' "$app_updates" </dev/null || echo off)
if [ "$updates" = on ]; then
  if set_up_updater; then
    in_data 'require("node:fs").writeFileSync("/data/updates/helper", "")' </dev/null || true
  else
    say "Admins can't update from the app on this server. Run a newer installer here instead."
  fi
else
  remove_updater
fi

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
echo 'It starts again by itself when the server restarts. Add and connect your TVs in Setup.'
echo
echo 'Your browser will warn you the first time, because the certificate was made on this server.'
echo 'Choose to continue. To stop the warning on a device, sign in, open your name and choose Trust this device.'
echo 'It shows a fingerprint. Only trust it if it matches this one:'
echo "  $fingerprint"
echo
echo 'Keep this port on your own network. Never forward it from the internet.'
exit 0
#__APP__
