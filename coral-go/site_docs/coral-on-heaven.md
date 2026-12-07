---
title: "Run Coral on a Heaven Computer"
description: "Start a Heaven cloud computer with Coral running, sign in at its own web address, link it to Coral Hub with one approval, and run agents on it."
---

# Run Coral on a Heaven Computer

[Heaven](https://heaven.dev) rents cloud computers that start in seconds. This tutorial gives a Heaven pool a setup script, so every Computer you create in that pool starts with Coral installed and running. You sign in to Coral at the Computer's own address, `https://NAME.heaven.dev`, with a password you create on the first visit. The Computer also offers itself to your Coral Hub: you approve it once in your browser, and after that it is in your Hub next to your other computers, where you start agents and teams on it.

It takes about ten minutes. You need:

- a Heaven account with a pool, or room to make one;
- a Coral Hub account (app.coralhub.dev, or your own Hub);
- a terminal with `ssh` on your own computer.

!!! note "What the script does to the Computer"
    It installs Coral's release for the Computer's processor, checks the download against the release's checksum list, and runs Coral as a service under the `heaven` login user. Coral listens on the Computer itself only (`127.0.0.1`). A small web server (nginx) stands in front of it on the port that the Computer's Heaven website forwards to, and accepts Heaven's gateway only. No public port is opened. Coral reaches your Hub outward, over TLS.

!!! warning "A Coral sign-in is a shell on the Computer"
    Whoever signs in to Coral can run commands on the Computer and use the agent logins on it. Two locks stand in front: Heaven shows the Computer's website only to people signed in to Heaven who have access to the Computer, and then Coral asks for its own password. Keep the website private in Heaven (its default) and choose a long password: Coral's password sign-in has no second factor.

## 1. Get the script

Copy the script at the [end of this page](#the-setup-script) into a file named `coral-heaven-setup.sh`. You do not have to change anything in it.

!!! note "Using the script accepts Coral's Terms of Service"
    By running this script you accept Coral's Terms of Service (`coral terms` prints them on any computer that has Coral). If you do not accept them, change `ACCEPT_TERMS=yes` at the top of the script to `no`: Coral is then installed but does not start until you accept the Terms over SSH.

The settings are at the top of the script. The defaults suit most people:

| Setting | Default | Meaning |
|---|---|---|
| `ACCEPT_TERMS` | `yes` | You accept Coral's Terms of Service by using the script. `no`: Coral is installed but does not start until you accept the Terms over SSH. |
| `CORAL_VERSION` | `latest` | A number such as `2.1.29` gives every Computer in the pool the same release. |
| `HUB_CONNECT` | `auto` | Coral asks your Hub for a code at each start, until the Computer is linked. `off`: link by hand later. |
| `HUB_MODE` | `launch` | What your Hub may do on the Computer: `view`, `interact`, or `launch` (also start agents and teams). |
| `ACCESS` | `website` | `website`: you reach Coral at `https://NAME.heaven.dev` with a Coral password. `hub`: no web address; Coral runs in Hub-only mode and you reach it through Coral Hub or an SSH tunnel. |
| `WEB_PORT` | `8000` | With `website`: the port Heaven's website forwards to. If you change it, also run `heaven website NAME --port N`. |
| `HEAVEN_GATEWAY` | `10.200.0.1` | With `website`: the address Heaven's gateway connects from. Every other address is refused on the web port. |
| `AGENT_SUDO` | `no` | Agents cannot use the `heaven` user's passwordless sudo. `yes` makes every agent root on the Computer. |
| `CORAL_PORT` | `8420` | Coral's port on the Computer. |

## 2. Give the script to a pool

**In Heaven's dashboard:** open your pool (or choose **New pool**), open its **Settings** tab, and under **Defaults** paste the whole script as the setup script. Every Computer created in the pool then runs it once, on first boot.

**Or for one Computer, from Heaven's command line.** Install it and sign in once:

```sh
curl -fsSL https://heaven.dev/install | sh
heaven login
```

`heaven login` also registers this computer's SSH key with Heaven. Then pass the script when you create the Computer, as step 3 shows.

## 3. Create a Computer

**In the dashboard:** open the pool's **Computers** tab and choose **New Computer**.

**From the command line** (the pool here is named `web`, the Computer `my-coral`):

```sh
# the pool already has the script:
heaven create my-coral --pool web --wait

# or give the script to this one Computer:
heaven create my-coral --pool web --wait --setup-script - < coral-heaven-setup.sh
```

Setup takes about a minute. Its output is in `/heaven/setup.log` on the Computer.

## 4. Sign in at the Computer's address

Coral asks for a one-time setup code before it lets anyone create the password. Only someone with a shell on the Computer can read it. Open a shell and ask for it:

```sh
ssh my-coral@heaven.dev
coral setup-code
```

The code is 8 characters, lasts 60 minutes and works once. Now open the Computer's address in your browser:

```text
https://my-coral.heaven.dev
```

Heaven asks you to sign in to Heaven if you are not. Then Coral shows **Create a password**: type the setup code and a long password. You are signed in to Coral's dashboard.

From now on the address asks for the password only. If you forget it, run `coral reset-password` in the Computer's shell; that signs every browser out.

## 5. Approve the Computer in your Hub

In the Computer's shell, read the setup log:

```sh
grep 'To connect' /heaven/setup.log
```

It has a line like this:

```text
[CLOUD] To connect this server to Coral Hub, open https://app.coralhub.dev/enroll?code=XXXX-XXXX and enter code XXXX-XXXX
```

Open that link in a browser where you are signed in to your Hub, and approve. That is the only time you do this for the Computer: once linked, it reconnects by itself at every start.

A code lasts a few minutes. Coral logs a new one when the old one expires, for an hour after each start. To see the newest:

```sh
sudo journalctl -u coral -o cat | grep 'To connect' | tail -1
```

After the hour, either restart Coral for a new code (`sudo systemctl restart coral`) or run `coral cloud connect`, which shows the link and waits while you approve.

To check from the Computer:

```sh
coral cloud status
```

## 6. Start an agent

Start a terminal or an agent from Coral's dashboard at the Computer's address, or from your Hub: the Computer now shows in your Hub's list of computers, under the name Heaven gave it, and works like any other computer there.

Heaven's default image comes with Claude Code, Codex, OpenCode and Pi installed. Each one needs you to sign in with its provider once. Do that in the Computer's shell (`ssh my-coral@heaven.dev`, then run the agent's own sign-in), and check what Coral finds:

```sh
coral cli-check
```

!!! warning "Launch mode is the widest access"
    With `HUB_MODE=launch`, whoever can use your Hub account can start agents on this Computer, and an agent can run code. Set `HUB_MODE=interact` or `view` for a Computer that should only be watched.

## If something goes wrong

| What you see | What to do |
|---|---|
| The Computer's state message in Heaven says setup failed | `cat /heaven/setup.log`. The script stops at the first problem and its last line starts with `[coral-setup] FAILED:` and says why. |
| The log says Coral is installed but not started | `ACCEPT_TERMS` was changed to `no`. The log prints the commands to read the Terms, accept them and start Coral. |
| No `To connect` line | `sudo journalctl -u coral -o cat | grep CLOUD` shows what Coral said about the Hub. `Could not start enrollment` means the Hub did not answer: check that the Computer can reach the internet, then `sudo systemctl restart coral`. |
| The Hub code expired before you approved | Use the newest one (step 5). |
| The Computer's address shows "403 Forbidden" from nginx | Heaven's gateway connects from another address than `HEAVEN_GATEWAY`. `sudo tail -3 /var/log/nginx/access.log` shows the address at the start of each line. Set `HEAVEN_GATEWAY` to it and run the script again. |
| The Computer's address shows "502 Bad Gateway" | Coral is not running: `sudo systemctl status coral`. If the Terms are not accepted yet, the setup log says how. |
| The script stops with "the web server did not start" | Something else uses port 8000. Set another `WEB_PORT`, run the script again, and run `heaven website my-coral --port N` on your own computer. |
| Coral says the setup code is not right | A code works once and is replaced when Coral restarts. Run `coral setup-code` again. |
| You changed a setting | Edit the script and run it again on the Computer: `sh coral-heaven-setup.sh`. It updates Coral and the service and keeps your data, your password and the Hub link. |

To see Coral's own log: `sudo journalctl -u coral -n 50 --no-pager`.

### Without a web address

Set `ACCESS=hub` if you do not want Coral at the Computer's address. Coral then runs in Hub-only mode and no web server is installed; on a Computer that already ran the script, running it again with `ACCESS=hub` closes the web address. You reach Coral through your Hub, or through an SSH tunnel. In one terminal, leave this running:

```sh
ssh -N -L 8420:127.0.0.1:8420 my-coral@heaven.dev
```

In a second terminal, open a shell on the Computer and ask for a sign-in link (single use, valid for 10 minutes). Open the link in your browser:

```sh
ssh my-coral@heaven.dev
coral open
```

## Stop or delete the Computer

```sh
heaven stop my-coral     # keeps the disk; start it again with: heaven start my-coral
heaven delete my-coral   # deletes it, without asking
```

A stopped Computer that starts again reconnects to your Hub by itself. A deleted Computer's entry stays in your Hub until you remove it there.

## The setup script

```sh
#!/bin/sh
# Coral on a Heaven Computer: first-boot setup script.
# Paste this whole file into the pool's "Setup script" box.
# It runs once, as the login user (heaven), with passwordless sudo.
# Safe to run again by hand: it updates Coral and keeps your data.
set -eu

# ---- Settings: edit before you paste -----------------------------------
# Using this script accepts Coral's Terms of Service (`coral terms` prints
# them). To decline, set this to no: Coral is then installed but does not
# start until you accept over SSH (see the end).
ACCEPT_TERMS=yes
# "latest", or a release such as 2.1.29 to pin every Computer to it.
CORAL_VERSION=latest
# Coral listens on 127.0.0.1 only, on this port.
CORAL_PORT=8420
# How you reach Coral's dashboard.
# website: open https://<computer name>.heaven.dev and sign in with a Coral
#   password you create on first visit. Heaven shows that address only to
#   people it has signed in and who have access to the Computer.
# hub: no web address. Coral runs in Hub-only mode; reach it through
#   Coral Hub or an SSH tunnel.
ACCESS=website
# website only: the port Heaven's website forwards to (8000 on Heaven's
# default image; if you change it, also run `heaven website NAME --port N`).
WEB_PORT=8000
# website only: the address Heaven's gateway connects from. Nothing else
# may use the web port.
HEAVEN_GATEWAY=10.200.0.1
# What Coral Hub may do on this Computer once you link it with
# `coral cloud connect`: view, interact or launch (launch: the Hub can also
# start agents and teams here).
HUB_MODE=launch
# auto: at every start, until this Computer is linked, Coral asks your Hub
# for a code and writes the link and code to its log (and this script
# prints them). You approve once in your browser; no key is stored here.
# off: link later by hand with `coral cloud connect`.
HUB_CONNECT=auto
# Coral Hub (app.coralhub.dev). Leave as it is.
HUB_URL=default
# no: agents cannot use sudo (the service cannot gain privileges).
# yes: agents can use heaven's passwordless sudo, so they are root.
AGENT_SUDO=no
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
case "$ACCESS" in website|hub) ;; *) die "ACCESS must be website or hub" ;; esac
case "$WEB_PORT" in ''|*[!0-9]*) die "WEB_PORT must be a number" ;; esac
[ "$WEB_PORT" != "$CORAL_PORT" ] || die "WEB_PORT and CORAL_PORT must differ"
case "$HEAVEN_GATEWAY" in ''|*[!0-9.]*) die "HEAVEN_GATEWAY must be an IPv4 address" ;; esac
case "$HUB_MODE" in view|interact|launch) ;; *) die "HUB_MODE must be view, interact or launch" ;; esac
case "$HUB_CONNECT" in auto|off) ;; *) die "HUB_CONNECT must be auto or off" ;; esac
case "$HUB_URL" in default|https://*) ;; *) die "HUB_URL must be default or start with https://" ;; esac

[ "$(id -u)" -ne 0 ] || die "run as the login user, not root: Coral must not run as root"
sudo -n true 2>/dev/null || die "this user needs passwordless sudo"

# 1. Prerequisites. Skipped when they are already there.
need=""
for p in tmux git curl tar; do
  command -v "$p" >/dev/null 2>&1 || need="$need $p"
done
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

# 2. Pick the release file for this machine.
case "$(uname -m)" in
  x86_64|amd64)  arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) die "unsupported processor: $(uname -m)" ;;
esac
if [ "$CORAL_VERSION" = latest ]; then
  base=$REPO/releases/latest/download
  asset=coral-linux-$arch.tar.gz
else
  base=$REPO/releases/download/v$CORAL_VERSION
  asset=coral-linux-$arch-$CORAL_VERSION.tar.gz
fi

# 3. Download, and check the file against the release's SHA256SUMS.txt.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
say "downloading $asset"
curl -fsSL --retry 3 --proto '=https' --tlsv1.2 -o "$tmp/SHA256SUMS.txt" "$base/SHA256SUMS.txt" \
  || die "could not download SHA256SUMS.txt from $base (is CORAL_VERSION a real release?)"
curl -fsSL --retry 3 --proto '=https' --tlsv1.2 -o "$tmp/$asset" "$base/$asset" \
  || die "could not download $asset"
want=$(awk -v f="$asset" '$2 == f { print $1; exit }' "$tmp/SHA256SUMS.txt")
[ -n "$want" ] || die "$asset is not listed in SHA256SUMS.txt"
have=$(sha256sum "$tmp/$asset" | awk '{ print $1 }')
[ "$want" = "$have" ] || die "checksum mismatch for $asset (want $want, have $have)"
say "checksum ok"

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
flags="$flags --cloud-max-mode $HUB_MODE --cloud-connect $HUB_CONNECT"
[ "$HUB_URL" = default ] || flags="$flags --cloud-url $HUB_URL"
if [ "$AGENT_SUDO" = yes ]; then nnp=false; else nnp=true; fi
# Website access: every request, this computer's included, must carry a
# sign-in. Set on the service itself, so Coral is locked from its first start.
if [ "$ACCESS" = website ]; then lock="Environment=CORAL_REQUIRE_AUTH_ON_LOOPBACK=1"; else lock="# (hub access: Hub-only mode locks Coral)"; fi
sudo tee /etc/systemd/system/coral.service >/dev/null <<UNIT
[Unit]
Description=Coral server
After=network-online.target
Wants=network-online.target
ConditionPathExists=$DATA_DIR/.eula-accepted

[Service]
Type=simple
User=$RUN_USER
Group=$RUN_GROUP
WorkingDirectory=$RUN_HOME
Environment=HOME=$RUN_HOME
Environment=CORAL_DATA_DIR=$DATA_DIR
$lock
Environment=PATH=$RUN_HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin
ExecStart=$BIN_DIR/coral $flags
Restart=on-failure
RestartSec=5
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
if [ ! -e "$DATA_DIR/.eula-accepted" ] && [ "$ACCEPT_TERMS" = yes ]; then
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

# 7. Start, and wait until Coral answers.
name=$(hostname)
if [ -e "$DATA_DIR/.eula-accepted" ]; then
  since=$(date '+%Y-%m-%d %H:%M:%S')
  # Hub-only mode is remembered in Coral's data folder; website access needs it off.
  [ "$ACCESS" = hub ] || [ ! -e "$DATA_DIR/hub-only" ] || CORAL_DATA_DIR=$DATA_DIR "$BIN_DIR/coral" hub-only off >/dev/null
  sudo systemctl restart coral.service
  i=0
  until curl -fsS -o /dev/null "http://127.0.0.1:$CORAL_PORT/api/health" 2>/dev/null; do
    i=$((i + 1))
    [ $i -lt 30 ] || { sudo journalctl -u coral.service -n 30 --no-pager || true; die "Coral did not answer on port $CORAL_PORT"; }
    sleep 1
  done
  say "Coral is running: $(curl -fsS "http://127.0.0.1:$CORAL_PORT/api/health")"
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
```
