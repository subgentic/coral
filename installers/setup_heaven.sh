#!/bin/sh
# Coral on a Heaven Computer: first-boot setup script.
# The pool's setup script downloads and runs this file (see the tutorial).
# It runs once, as the login user (heaven), with passwordless sudo.
# Safe to run again by hand: it updates Coral and keeps your data.
set -eu
set +x
# The Hub's one-time link token (HUB_CONNECT=token) is taken out of the
# environment at once, so no program this script starts inherits it.
LINK_TOKEN=${CORAL_LINK_TOKEN:-}
unset CORAL_LINK_TOKEN

# ---- Settings: each one can be set in front of the command, for example
#      HUB_MODE=view sh setup_heaven.sh
# Using this script accepts Coral's Terms of Service (`coral terms` prints
# them). To decline, run it with ACCEPT_TERMS=no: Coral is then installed but
# does not start until you accept over SSH (see the end).
ACCEPT_TERMS=${ACCEPT_TERMS:-yes}
# "latest", or a release such as 2.1.29 to pin every Computer to it.
CORAL_VERSION=${CORAL_VERSION:-latest}
# The SHA-256 of that release's Linux files, when whoever starts this script
# already knows it (Coral Hub does). The download is then checked against
# this value and SHA256SUMS.txt is not fetched: the checksum did not come
# from the place the file came from. Needs a pinned CORAL_VERSION.
CORAL_SHA256_AMD64=${CORAL_SHA256_AMD64:-}
CORAL_SHA256_ARM64=${CORAL_SHA256_ARM64:-}
# Coral listens on 127.0.0.1 only, on this port.
CORAL_PORT=${CORAL_PORT:-8420}
# website: open https://<computer name>.heaven.dev and sign in with a Coral
#   password you create on first visit. Heaven shows that address only to
#   people it has signed in and who have access to the Computer.
# hub: no web address. Coral runs in Hub-only mode; reach it through
#   Coral Hub or an SSH tunnel.
# The default is website, or hub when HUB_CONNECT=token.
ACCESS=${ACCESS:-}
# website only: the port Heaven's website forwards to (8000 on Heaven's
# default image; if you change it, also run `heaven website NAME --port N`).
WEB_PORT=${WEB_PORT:-8000}
# website only: the address Heaven's gateway connects from. Nothing else
# may use the web port.
HEAVEN_GATEWAY=${HEAVEN_GATEWAY:-10.200.0.1}
# What Coral Hub may do on this Computer once linked: view, interact or
# launch (launch: the Hub can also start agents and teams here).
HUB_MODE=${HUB_MODE:-launch}
# auto: at every start, until this Computer is linked, Coral asks your Hub
# for a code and writes the link and code to its log (and this script
# prints them). You approve once in your browser; no key is stored here.
# off: link later by hand with `coral cloud connect`.
# token: for a Computer that Coral Hub creates. The Hub passes a one-time
#   link token in the boot variable CORAL_LINK_TOKEN; Coral trades it once
#   for its link, and nothing is typed on this Computer. The person then
#   approves the new Computer in Coral Hub. The Hub also confirms the Terms
#   the person accepted there. Needs a pinned
#   CORAL_VERSION with its CORAL_SHA256_..., and ACCESS=hub.
HUB_CONNECT=${HUB_CONNECT:-auto}
# token only, optional: this Computer's id at Heaven, when the Hub or Heaven
# gives it. Coral sends it with the token, beside this Computer's name, so
# the Hub can compare both with the Computer it created. Not a secret.
HEAVEN_COMPUTER_ID=${HEAVEN_COMPUTER_ID:-}
# Coral Hub (app.coralhub.dev). Leave as it is.
# A self-hosted Hub: its plain https address, such as https://hub.example.com
HUB_URL=${HUB_URL:-default}
# no: agents cannot use sudo (the service cannot gain privileges).
# yes: agents can use heaven's passwordless sudo, so they are root.
AGENT_SUDO=${AGENT_SUDO:-no}
# ------------------------------------------------------------------------

REPO=https://github.com/subgentic/coral
RUN_USER=$(id -un)
RUN_GROUP=$(id -gn)
RUN_HOME=$HOME
DATA_DIR=$RUN_HOME/.coral
BIN_DIR=/usr/local/bin

say() { printf '[coral-setup] %s\n' "$*"; }
die() { printf '[coral-setup] FAILED: %s\n' "$*" >&2; exit 1; }

# Check the settings before anything is downloaded or changed.
case "$HUB_CONNECT" in auto|off|token) ;; *) die "HUB_CONNECT must be auto, off or token" ;; esac
if [ -z "$ACCESS" ]; then
  if [ "$HUB_CONNECT" = token ]; then ACCESS=hub; else ACCESS=website; fi
fi
case "$ACCESS" in website|hub) ;; *) die "ACCESS must be website or hub" ;; esac
case "$CORAL_PORT" in ''|*[!0-9]*) die "CORAL_PORT must be a number" ;; esac
case "$CORAL_VERSION" in
  latest) ;;
  ''|*[!0-9A-Za-z.-]*) die "CORAL_VERSION must be latest or a release such as 2.1.36" ;;
esac
for h in "$CORAL_SHA256_AMD64" "$CORAL_SHA256_ARM64"; do
  [ -z "$h" ] && continue
  [ "${#h}" -eq 64 ] || die "a CORAL_SHA256_... value must be 64 hex characters"
  case "$h" in *[!0-9a-f]*) die "a CORAL_SHA256_... value must be 64 lower-case hex characters" ;; esac
  [ "$CORAL_VERSION" != latest ] || die "CORAL_SHA256_... needs a pinned CORAL_VERSION, not latest"
done
case "$(uname -m)" in
  x86_64|amd64)  arch=amd64; pinned=$CORAL_SHA256_AMD64 ;;
  aarch64|arm64) arch=arm64; pinned=$CORAL_SHA256_ARM64 ;;
  *) die "unsupported processor: $(uname -m)" ;;
esac
if [ "$HUB_CONNECT" = token ]; then
  # A Computer the Hub made has no web address and no password: Coral Hub is
  # the only way in. The release and its checksum are the Hub's choice.
  [ "$ACCESS" = hub ] || die "HUB_CONNECT=token needs ACCESS=hub"
  [ -n "$pinned" ] || die "HUB_CONNECT=token needs CORAL_VERSION and CORAL_SHA256_AMD64 or CORAL_SHA256_ARM64 for this processor ($arch)"
  case "$LINK_TOKEN" in
    '') [ -e "$DATA_DIR/.eula-accepted" ] || die "HUB_CONNECT=token needs the boot variable CORAL_LINK_TOKEN" ;;
    chb_*)
      [ "${#LINK_TOKEN}" -ge 20 ] && [ "${#LINK_TOKEN}" -le 512 ] || die "CORAL_LINK_TOKEN is not a Coral Hub link token"
      case "${LINK_TOKEN#chb_}" in *[!A-Za-z0-9_-]*) die "CORAL_LINK_TOKEN is not a Coral Hub link token" ;; esac ;;
    *) die "CORAL_LINK_TOKEN is not a Coral Hub link token" ;;
  esac
  if [ -n "$HEAVEN_COMPUTER_ID" ]; then
    [ "${#HEAVEN_COMPUTER_ID}" -le 64 ] || die "HEAVEN_COMPUTER_ID is too long"
    case "$HEAVEN_COMPUTER_ID" in *[!A-Za-z0-9_-]*) die "HEAVEN_COMPUTER_ID may hold letters, digits, - and _ only" ;; esac
  fi
elif [ -n "$HEAVEN_COMPUTER_ID" ]; then
  die "HEAVEN_COMPUTER_ID is only used with HUB_CONNECT=token"
elif [ -n "$LINK_TOKEN" ]; then
  die "CORAL_LINK_TOKEN is only used with HUB_CONNECT=token"
fi
case "$WEB_PORT" in ''|*[!0-9]*) die "WEB_PORT must be a number" ;; esac
[ "$WEB_PORT" != "$CORAL_PORT" ] || die "WEB_PORT and CORAL_PORT must differ"
case "$HEAVEN_GATEWAY" in ''|*[!0-9.]*) die "HEAVEN_GATEWAY must be an IPv4 address" ;; esac
case "$HUB_MODE" in view|interact|launch) ;; *) die "HUB_MODE must be view, interact or launch" ;; esac
# HUB_URL goes into the service file: only a plain https address is taken
# (letters, digits and . - _ ~ : /), so no space, new line, quote, % or $.
case "$HUB_URL" in
  default) ;;
  https://[A-Za-z0-9]*)
    case "${HUB_URL#https://}" in
      *[!A-Za-z0-9._~:/-]*) die "HUB_URL must be a plain https address: letters, digits and . - _ ~ : / only (no spaces or other characters)" ;;
    esac
    [ "${#HUB_URL}" -le 255 ] || die "HUB_URL is too long (255 characters at most)" ;;
  *) die "HUB_URL must be default or start with https://" ;;
esac

[ "$(id -u)" -ne 0 ] || die "run as the login user, not root: Coral must not run as root"
sudo -n true 2>/dev/null || die "this user needs passwordless sudo"

# 1. Prerequisites. Skipped when they are already there.
need=""
for p in tmux git curl tar; do
  command -v "$p" >/dev/null 2>&1 || need="$need $p"
done
[ "$HUB_CONNECT" != token ] || command -v ss >/dev/null 2>&1 || need="$need iproute2"
[ -e /etc/ssl/certs/ca-certificates.crt ] || need="$need ca-certificates"
if [ "$ACCESS" = website ]; then
  command -v nginx >/dev/null 2>&1 || [ -x /usr/sbin/nginx ] || need="$need nginx-light"
fi
if [ -n "$need" ]; then
  say "installing:$need"
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  # shellcheck disable=SC2086
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $need >/dev/null
fi

# Token link: note what already listens beyond this Computer itself, before
# Coral is installed. Step 8 proves this setup added nothing to it.
# Prints "tcp|udp address:port" for every listener not bound to loopback.
open_listeners() {
  sudo ss -Htuln | awk '{ print $1, $5 }' \
    | grep -vE ' (127\.[0-9.]+(%[A-Za-z0-9_.-]+)?|\[::1\]|\[::ffff:127\.[0-9.]+\]):[0-9]+$' | sort -u || true
}
open_before=""
[ "$HUB_CONNECT" != token ] || open_before=$(open_listeners)

# 2. Pick the release file for this machine.
if [ "$CORAL_VERSION" = latest ]; then
  base=$REPO/releases/latest/download
  asset=coral-linux-$arch.tar.gz
else
  base=$REPO/releases/download/v$CORAL_VERSION
  asset=coral-linux-$arch-$CORAL_VERSION.tar.gz
fi

# 3. Download over HTTPS only (redirects too), and check the file. With a
# CORAL_SHA256_... value the file must match it, and nothing else is asked;
# without one it must match the release's SHA256SUMS.txt. Nothing is
# unpacked or installed before the check passes.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# A download that stalls for a minute is given up and tried again, so a first boot never hangs on it.
fetch() { curl -fsSL --retry 3 --connect-timeout 30 --speed-limit 1000 --speed-time 60 --proto '=https' --proto-redir '=https' --tlsv1.2 -o "$1" "$2"; }
say "downloading $asset"
if [ -n "$pinned" ]; then
  want=$pinned
  how="the CORAL_SHA256 value given to this script"
else
  fetch "$tmp/SHA256SUMS.txt" "$base/SHA256SUMS.txt" \
    || die "could not download SHA256SUMS.txt from $base (is CORAL_VERSION a real release?)"
  want=$(awk -v f="$asset" '$2 == f { print $1; exit }' "$tmp/SHA256SUMS.txt")
  [ -n "$want" ] || die "$asset is not listed in SHA256SUMS.txt"
  how="the release's SHA256SUMS.txt"
fi
fetch "$tmp/$asset" "$base/$asset" || die "could not download $asset"
have=$(sha256sum "$tmp/$asset" | awk '{ print $1 }')
[ "$want" = "$have" ] || die "checksum mismatch for $asset (want $want, have $have): nothing was installed"
say "checksum ok ($how)"

# 4. Install the programs, owned by root so an agent cannot replace them.
mkdir "$tmp/x"
tar -xzf "$tmp/$asset" -C "$tmp/x" --no-same-owner
n=0
for f in $(find "$tmp/x" -type f \( -name 'coral' -o -name 'coral-*' -o -name 'launch-coral' \)); do
  sudo install -m 0755 -o root -g root "$f" "$BIN_DIR/$(basename "$f")"
  n=$((n + 1))
done
[ -x "$BIN_DIR/coral" ] || die "the release file held no coral program"
say "installed $n programs in $BIN_DIR: $("$BIN_DIR/coral" --version 2>/dev/null | head -1)"

# 5. The service. Coral runs as $RUN_USER, on loopback only, and restarts on failure.
flags="--host 127.0.0.1 --port $CORAL_PORT --no-browser --backend tmux"
[ "$ACCESS" = hub ] && flags="$flags --hub-only"
# Token link: Coral never shows a code; it reads the token file at its start.
if [ "$HUB_CONNECT" = token ]; then connect=off; else connect=$HUB_CONNECT; fi
flags="$flags --cloud-max-mode $HUB_MODE --cloud-connect $connect"
[ "$HUB_URL" = default ] || flags="$flags --cloud-url \"$HUB_URL\""
if [ "$AGENT_SUDO" = yes ]; then nnp=false; else nnp=true; fi
# Website access: every request, this computer's included, must carry a
# sign-in. Set on the service itself, so Coral is locked from its first start.
if [ "$ACCESS" = website ]; then lock="Environment=CORAL_REQUIRE_AUTH_ON_LOOPBACK=1"; else lock="# (hub access: Hub-only mode locks Coral)"; fi
if [ -n "$HEAVEN_COMPUTER_ID" ]; then hid="Environment=CORAL_HEAVEN_COMPUTER_ID=$HEAVEN_COMPUTER_ID"; else hid="# (no Heaven computer id was given)"; fi
sudo tee /etc/systemd/system/coral.service >/dev/null <<UNIT
[Unit]
Description=Coral server
After=network-online.target
Wants=network-online.target
# Coral starts when the Terms are accepted here, or when a Hub link token
# waits (the Hub then confirms the Terms). Otherwise it is not started.
ConditionPathExists=|$DATA_DIR/.eula-accepted
ConditionPathExists=|/run/coral/bootstrap.d/credential

[Service]
Type=simple
User=$RUN_USER
Group=$RUN_GROUP
WorkingDirectory=$RUN_HOME
Environment=HOME=$RUN_HOME
Environment=CORAL_DATA_DIR=$DATA_DIR
$lock
$hid
Environment=PATH=$RUN_HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin
ExecStart=$BIN_DIR/coral $flags
Restart=on-failure
RestartSec=5
# 2, 3, 4: a Hub link token was refused, or the Hub did not confirm the
# Terms, or could not be reached. The token is used up: do not start again.
RestartPreventExitStatus=2 3 4
KillMode=process
NoNewPrivileges=$nnp
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable coral.service >/dev/null 2>&1

# 5b. Website access: a small web server in front of Coral. Coral itself
# stays on 127.0.0.1; only Heaven's gateway may reach the web port.
site=/etc/nginx/conf.d/coral.conf
if [ "$ACCESS" = website ]; then
  sudo rm -f /etc/nginx/sites-enabled/default
  sudo tee "$site" >/dev/null <<NGINX
# Written by the Coral setup script. Heaven's website -> Coral.
map \$http_x_forwarded_host \$coral_host {
  default \$http_x_forwarded_host;
  ""      \$http_host;
}
map \$http_upgrade \$coral_connection {
  default upgrade;
  ""      close;
}
server {
  listen 0.0.0.0:$WEB_PORT;
  server_name _;
  allow $HEAVEN_GATEWAY;
  deny all;
  client_max_body_size 200m;
  location / {
    proxy_pass http://127.0.0.1:$CORAL_PORT;
    proxy_http_version 1.1;
    proxy_set_header Host              \$coral_host;
    proxy_set_header X-Forwarded-Host  \$coral_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For   \$remote_addr;
    proxy_set_header Upgrade           \$http_upgrade;
    proxy_set_header Connection        \$coral_connection;
    proxy_buffering off;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
  }
}
NGINX
  sudo nginx -t >/dev/null 2>&1 || { sudo nginx -t || true; die "the web server settings were refused"; }
  sudo systemctl enable nginx >/dev/null 2>&1
  sudo systemctl restart nginx || die "the web server did not start (is something else on port $WEB_PORT?)"
else
  # Switched back to hub: take the web address away.
  if [ -e "$site" ]; then
    sudo rm -f "$site"
    sudo systemctl disable --now nginx >/dev/null 2>&1 || true
  fi
fi

# 6. The Terms: recorded once, only when the person who pasted this script said yes.
# With a Hub link token nothing is recorded here: the person accepted them in
# Coral Hub, and Coral starts only if the Hub confirms that for this version.
if [ ! -e "$DATA_DIR/.eula-accepted" ] && [ "$ACCEPT_TERMS" = yes ] && [ "$HUB_CONNECT" != token ]; then
  say "recording the Terms acceptance given in this script (ACCEPT_TERMS=yes)"
  CORAL_DATA_DIR=$DATA_DIR "$BIN_DIR/coral" --host 127.0.0.1 --port "$CORAL_PORT" \
    --no-browser --cloud-url off --accept-terms >"$tmp/first-run.log" 2>&1 &
  pid=$!
  i=0
  while [ ! -e "$DATA_DIR/.eula-accepted" ] && [ $i -lt 30 ] && kill -0 "$pid" 2>/dev/null; do
    sleep 1; i=$((i + 1))
  done
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  [ -e "$DATA_DIR/.eula-accepted" ] || { cat "$tmp/first-run.log"; die "the Terms acceptance was not recorded"; }
fi

# 6b. Token link: put the token where Coral reads it at its start, and only
# there: a folder in memory (tmpfs) that only Coral's user can open. Coral
# removes the file as it reads it. The token is never printed, never on a
# command line and never in the service's environment.
token_waits=no
if [ -n "$LINK_TOKEN" ]; then
  sudo install -d -m 0755 -o root -g root /run/coral
  sudo rm -rf /run/coral/bootstrap.d
  sudo install -d -m 0700 -o "$RUN_USER" -g "$RUN_GROUP" /run/coral/bootstrap.d
  [ "$(stat -f -c %T /run/coral/bootstrap.d)" = tmpfs ] || die "/run is not kept in memory (tmpfs): the link token was not written"
  (umask 077; printf '%s\n' "$LINK_TOKEN" >/run/coral/bootstrap.d/credential)
  token_waits=yes
fi
LINK_TOKEN=""

# 7. Start, and wait until Coral answers.
name=$(hostname)
if [ -e "$DATA_DIR/.eula-accepted" ] || [ "$token_waits" = yes ]; then
  since=$(date '+%Y-%m-%d %H:%M:%S')
  # Hub-only mode is remembered in Coral's data folder; website access needs it off.
  [ "$ACCESS" = hub ] || [ ! -e "$DATA_DIR/hub-only" ] || CORAL_DATA_DIR=$DATA_DIR "$BIN_DIR/coral" hub-only off >/dev/null
  sudo systemctl restart coral.service
  i=0
  until curl -fsS -o /dev/null "http://127.0.0.1:$CORAL_PORT/api/health" 2>/dev/null; do
    i=$((i + 1))
    if [ "$token_waits" = yes ] && [ "$(systemctl show -p ActiveState --value coral.service)" != active ] \
      && [ "$(systemctl show -p ActiveState --value coral.service)" != activating ]; then
      # Coral trades the token before it serves anything, and exits when the Hub says no.
      sudo rm -f /run/coral/bootstrap.d/credential
      sudo journalctl -u coral.service --since "$since" -n 30 --no-pager -o cat || true
      die "Coral Hub did not link this Computer (Coral's exit code $(systemctl show -p ExecMainStatus --value coral.service): 2 the token was refused, expired or already used; 3 the Hub did not confirm the Terms for this Coral version; 4 the Hub could not be reached). Coral is not running. Make a new Computer from Coral Hub."
    fi
    [ $i -lt 90 ] || { sudo journalctl -u coral.service -n 30 --no-pager || true; die "Coral did not answer on port $CORAL_PORT"; }
    sleep 1
  done
  say "Coral is running: $(curl -fsS "http://127.0.0.1:$CORAL_PORT/api/health")"
  if [ "$HUB_CONNECT" = token ]; then
    # 8. The link, and the proof that this Computer is reached through it only.
    [ ! -e /run/coral/bootstrap.d/credential ] || { sudo rm -f /run/coral/bootstrap.d/credential; die "Coral did not read the link token; it was removed"; }
    # Linked means Coral holds its Hub link: connected, or connecting or
    # retrying while the connection comes up (it waits up to 20 seconds here).
    i=0
    while :; do
      status=$(CORAL_DATA_DIR=$DATA_DIR "$BIN_DIR/coral" cloud status --url "http://127.0.0.1:$CORAL_PORT" 2>&1) || die "Coral did not report its Hub link: $status"
      state=$(printf '%s\n' "$status" | awk '$1 == "State:" { print $2; exit }')
      i=$((i + 1))
      [ "$state" != connected ] && [ $i -lt 20 ] || break
      sleep 1
    done
    printf '%s\n' "$status" | sed 's/^/  /'
    printf '%s\n' "$status" | grep -q '^Hub-only:  on' || die "Coral is not in Hub-only mode"
    case "$state" in
      connected) ;;
      connecting|retrying) say "linked; the connection to Coral Hub is not up yet (Coral keeps trying by itself)" ;;
      # Any other state (idle, revoked, ...) is no link. A link that waits for approval on the Hub is one of the three above.
      *) die "this Computer is not linked to Coral Hub (state: ${state:-unknown})" ;;
    esac
    # Coral's own listeners: exactly one, on this Computer only.
    pids=$(cat /sys/fs/cgroup/system.slice/coral.service/cgroup.procs 2>/dev/null || systemctl show -p MainPID --value coral.service)
    all=$(sudo ss -Htulnp)
    mine=""
    for p in $pids; do
      mine="$mine
$(printf '%s\n' "$all" | grep -F "pid=$p," | awk '{ print $1, $5 }' || true)"
    done
    mine=$(printf '%s\n' "$mine" | sed '/^$/d' | sort -u)
    [ "$mine" = "tcp 127.0.0.1:$CORAL_PORT" ] || die "Coral must listen on 127.0.0.1:$CORAL_PORT only, but it listens on: $(printf '%s' "$mine" | tr '\n' ',')"
    open_after=$(open_listeners)
    added=$(printf '%s\n' "$open_after" | grep -vxF -e "$open_before" | sed '/^$/d' || true)
    [ -z "$added" ] || die "this setup opened a port to the network: $(printf '%s' "$added" | tr '\n' ',')"
    [ ! -e "$site" ] || die "a web address is still set up for Coral ($site)"
    say "open ports: Coral listens on 127.0.0.1:$CORAL_PORT only; this setup opened no port to the network."
    say "listening beyond this Computer before and after setup (the image's own): $(printf '%s' "${open_after:-none}" | tr '\n' ',')"
    say "Coral Hub took the link token. Nothing more to do on this Computer."
    say "Waiting for approval on the Hub: open Coral Hub > Computers and keep this Computer ($name). An unapproved link ends after 24 hours."
    exit 0
  fi
  if [ "$ACCESS" = website ]; then
    if [ -e "$DATA_DIR/password" ]; then
      cat <<NEXT
[coral-setup] Next: open https://$name.heaven.dev and sign in with your Coral password.
NEXT
    else
      cat <<NEXT
[coral-setup] Next, from your own computer:
  1. Get the one-time setup code (8 characters, lasts 60 minutes):
       ssh $name@heaven.dev coral setup-code
  2. Open https://$name.heaven.dev (sign in to Heaven if it asks).
  3. Coral asks you to create a password: type the setup code and a long
     password. You are signed in. Next time it asks only for the password.
NEXT
    fi
  else
    cat <<NEXT
[coral-setup] Next, from your own computer:
  1. Open a private tunnel and leave it running:
       ssh -N -L $CORAL_PORT:127.0.0.1:$CORAL_PORT $name@heaven.dev
  2. In a second terminal, get a sign-in link (single use, 10 minutes):
       ssh $name@heaven.dev coral open
  3. Open that link in your browser.
NEXT
  fi
  if [ "$HUB_CONNECT" = auto ]; then
    # Coral logs the link and code a few seconds after it starts.
    i=0; hub=""
    while [ $i -lt 20 ] && [ -z "$hub" ]; do
      hub=$(sudo journalctl -u coral.service --since "$since" --no-pager -o cat 2>/dev/null \
        | grep -E 'To connect this server to Coral Hub, open|Coral Hub: this server is connected|Could not start enrollment' | tail -1 || true)
      [ -n "$hub" ] || sleep 1
      i=$((i + 1))
    done
    say "Coral Hub (this Computer allows the Hub: $HUB_MODE):"
    if [ -n "$hub" ]; then
      printf '  %s\n' "$hub"
      say "Coral logs a new code when one expires, for an hour. The newest: ssh $name@heaven.dev sudo journalctl -u coral -o cat | grep 'To connect' | tail -1"
    else
      say "no code yet. Look for it with: ssh $name@heaven.dev sudo journalctl -u coral -o cat | grep CLOUD"
    fi
  else
    say "To link this Computer to Coral Hub (it allows the Hub: $HUB_MODE): ssh -t $name@heaven.dev coral cloud connect"
  fi
else
  cat <<NEXT
[coral-setup] Coral is installed but NOT started: the Terms are not accepted.
  Read them, then accept and start, from your own computer:
       ssh $name@heaven.dev coral terms
       ssh -t $name@heaven.dev coral --host 127.0.0.1 --port $CORAL_PORT --no-browser --accept-terms
       (press Ctrl+C once it says "Press Ctrl+C to stop"), then:
       ssh $name@heaven.dev sudo systemctl start coral
NEXT
  [ "$ACCESS" != website ] || cat <<NEXT
  Then get the one-time setup code and create your password in the browser:
       ssh $name@heaven.dev coral setup-code
       open https://$name.heaven.dev
NEXT
fi
