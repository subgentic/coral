---
title: "Run Coral on a Heaven Computer"
description: "Start a Heaven cloud computer with Coral running: use it standalone at its own web address, or link it to Coral Hub with one approval."
---

# Run Coral on a Heaven Computer

[Heaven](https://heaven.dev) rents cloud computers that start in seconds. Give a Heaven pool one of the short scripts below and every Computer you create in it starts with Coral installed and running. It takes about ten minutes.

**Which one?**

- **Standalone:** Use Coral at `https://<name>.heaven.dev` with a Coral password — only a Heaven account is needed, and you can link a Hub later with `coral cloud connect`.
- **Linked to Coral Hub:** Connect the Computer to Coral Hub (`app.coralhub.dev`, or your own Hub) with one browser approval so it appears next to your other computers.

Both scripts download `setup_heaven.sh` from a pinned Coral release (`v2.1.31`) on GitHub, verify it against that release's `SHA256SUMS.txt` (stopping if they differ), and run it as the Computer's login user with `sudo`. **Read the full script before you run it:** it is `installers/setup_heaven.sh` at [github.com/subgentic/coral/blob/v2.1.31/installers/setup_heaven.sh](https://github.com/subgentic/coral/blob/v2.1.31/installers/setup_heaven.sh), and the release attaches the same file.

!!! note "Using the script accepts Coral's Terms of Service"
    To decline, put `ACCEPT_TERMS=no` in front of `sh` on the script's last line. Coral is then installed but does not start until you accept the Terms over SSH (`coral terms`, then start once with `--accept-terms`).

!!! warning "A Coral sign-in is a shell on the Computer"
    Whoever signs in to Coral can run commands on the Computer. Keep the Computer's website private in Heaven (its default) and choose a long password. By default `AGENT_SUDO=no`, so Coral's systemd service runs with `NoNewPrivileges=true` and agents cannot use Heaven's passwordless `sudo`.

---

## Option A: Standalone (no Coral Hub)

Use this when you want Coral on a Heaven Computer by itself, without linking a Hub.

### 1. Give the script to a pool

In Heaven's dashboard, open your pool (or choose **New pool**), open its **Settings** tab, and under **Defaults** paste this as the setup script:

```sh
#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
u=https://github.com/subgentic/coral/releases/download/v2.1.31
curl -fsSL "$u/setup_heaven.sh" -o "$d/setup_heaven.sh"
curl -fsSL "$u/SHA256SUMS.txt" -o "$d/SHA256SUMS.txt"
(cd "$d" && grep '  setup_heaven.sh$' SHA256SUMS.txt | sha256sum -c -)
CORAL_VERSION=2.1.31 HUB_CONNECT=off ACCESS=website sh "$d/setup_heaven.sh"
```

`CORAL_VERSION` takes the version number without `v` (`2.1.31`) so the installed binary matches the pinned release URL.

### 2. Create a Computer

Open the pool's **Computers** tab and choose **New Computer**. Setup takes about a minute. Its output is in `/heaven/setup.log` on the Computer.

### 3. Sign in

Open a shell on the Computer and ask for the one-time setup code (8 characters, valid for 60 minutes):

```sh
ssh my-coral@heaven.dev
coral setup-code
```

Open `https://my-coral.heaven.dev` (use your Computer's name), sign in to Heaven if it asks, then type the setup code and a new long password in Coral. Next time it asks only for the password.

### 4. Link a Hub later (optional)

Whenever you want to connect this Computer to Coral Hub, run this from your own computer (`-t` gives `coral cloud connect` a terminal so it can ask which Hub access mode you want):

```sh
ssh -t my-coral@heaven.dev coral cloud connect
```

Open the printed enrollment link in your browser, approve it, and choose **View**, **Interact**, or **Launch**. You can also link a Hub from Coral's web dashboard under **Settings > Coral Hub and remote access**.

---

## Option B: Linked to Coral Hub

Use this when you want every new Computer in the pool to enroll with Coral Hub (`app.coralhub.dev`, or your own Hub) automatically on first boot. You need a Heaven account and a Coral Hub account.

### 1. Give the script to a pool

In Heaven's dashboard, open your pool (or choose **New pool**), open its **Settings** tab, and under **Defaults** paste this as the setup script:

```sh
#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
u=https://github.com/subgentic/coral/releases/download/v2.1.31
curl -fsSL "$u/setup_heaven.sh" -o "$d/setup_heaven.sh"
curl -fsSL "$u/SHA256SUMS.txt" -o "$d/SHA256SUMS.txt"
(cd "$d" && grep '  setup_heaven.sh$' SHA256SUMS.txt | sha256sum -c -)
CORAL_VERSION=2.1.31 sh "$d/setup_heaven.sh"
```

By default this runs with `HUB_CONNECT=auto`, `HUB_MODE=launch`, `ACCESS=website`, and `AGENT_SUDO=no`. Optional overrides go in front of `sh` on the last line:

- **Limit what Coral Hub can do (`HUB_MODE`):** `launch` (default — view, interact, and start agents or teams), `interact` (chat and tasks, no new launches), or `view` (read-only). For example: `CORAL_VERSION=2.1.31 HUB_MODE=view sh "$d/setup_heaven.sh"`.
- **Disable the Computer's own web address (`ACCESS=hub`):** Skips nginx and runs Coral in Hub-only mode; reach it only through Coral Hub or an SSH tunnel.
- **Self-hosted Hub (`HUB_URL`):** Add `HUB_URL=https://your-hub.example` in front of `sh`.

### 2. Create a Computer

Open the pool's **Computers** tab and choose **New Computer**. Setup takes about a minute. Its output is in `/heaven/setup.log` on the Computer.

### 3. Approve the Computer in your Hub

SSH into the Computer and read the enrollment link from `/heaven/setup.log`:

```sh
ssh my-coral@heaven.dev
grep 'To connect' /heaven/setup.log
```

Open the link on that line in a browser where you are signed in to your Hub, and approve. You do this once; the Computer reconnects by itself after that and appears in your Hub next to your other computers.

If the first code expired before you opened it, Coral logs a fresh code for an hour; print the newest one with:

```sh
sudo journalctl -u coral -o cat | grep 'To connect' | tail -1
```

### 4. Sign in directly (optional when `ACCESS=website`)

With the default `ACCESS=website`, you can also open `https://my-coral.heaven.dev` directly. Run `coral setup-code` over SSH, open the address, sign in to Heaven if asked, and set a Coral password.

---

## Option C: Computers that Coral Hub creates (token link)

This mode is for a Coral Hub that creates Heaven Computers for you. You do not paste anything: the Hub passes the script and its settings when it creates the Computer, and the Computer links itself. Nothing is typed or signed in to on the Computer. The new Computer then waits in Coral Hub until you approve it there with one click (an unapproved link ends after 24 hours).

The Hub starts the script with these settings:

| Setting | Value |
|---|---|
| `HUB_CONNECT=token` | Link with a one-time token instead of a code you approve. |
| `CORAL_LINK_TOKEN` | The token (`chb_…`), as a Heaven boot variable. Single use and short-lived; the Hub makes one per Computer. |
| `CORAL_VERSION` | A pinned release, such as `2.1.36`. `latest` is refused. |
| `CORAL_SHA256_AMD64`, `CORAL_SHA256_ARM64` | The SHA-256 of that release's Linux files. The one for the Computer's processor is required. |
| `HUB_URL` | Your Hub's address, when it is not `app.coralhub.dev`. A plain `https://` address: letters, digits and `. - _ ~ : /` only. Anything else stops the setup before it installs. |
| `HEAVEN_COMPUTER_ID` | Optional: the Computer's id at Heaven. Coral sends it with the token, beside the Computer's name, so the Hub can compare both with the Computer it created. |

What the script does differently in this mode:

- **The token never leaves memory.** The script takes `CORAL_LINK_TOKEN` out of its environment first, so nothing it starts inherits it. It writes the token to `/run/coral/bootstrap.d/credential` (a tmpfs folder only Coral's user can open). Coral removes that file as it reads it, trades the token once at the Hub, and stores only its normal Hub link. The token is never printed, logged, put on a command line or given to the Coral service's environment.
- **The checksum comes from the Hub, not from the download.** The release file is fetched over HTTPS only (redirects included) and must match the `CORAL_SHA256_…` value the Hub passed. `SHA256SUMS.txt` is not fetched. On a mismatch the script stops before anything is unpacked or installed.
- **No web address and no password.** `ACCESS=hub` is the default and the only value accepted: Coral listens on `127.0.0.1` only, in Hub-only mode. Before it finishes, the script checks that Coral has exactly one listener (`127.0.0.1:8420`) and that the Computer listens on nothing beyond itself that it did not listen on before setup; it stops with `FAILED` otherwise and prints both lists in `/heaven/setup.log`.
- **The Terms are confirmed by the Hub.** The script records no acceptance. Coral starts only if the Hub confirms that you accepted the Terms for exactly this Coral version when you created the Computer.

When the script ends well, its last lines say that the Hub took the token and that the Computer waits for your approval in the Hub.

If the link fails, Coral is not running and the script's last line says why, with Coral's exit code: `2` the token was refused, expired or already used; `3` the Hub did not confirm the Terms for this version; `4` the Hub could not be reached. The token is used up either way: create a new Computer from the Hub.

`HUB_MODE` (default `launch`) and `AGENT_SUDO` (default `no`) work as in Option B.

---

## Agent sudo and other settings

`AGENT_SUDO=no` is the default: Coral's systemd unit sets `NoNewPrivileges=true`, so agents running inside Coral cannot use Heaven's passwordless `sudo`. Only set `AGENT_SUDO=yes` if you intentionally want agents on that Computer to have root access.

All supported settings (`ACCEPT_TERMS`, `CORAL_VERSION`, `CORAL_PORT`, `ACCESS`, `WEB_PORT`, `HEAVEN_GATEWAY`, `HUB_MODE`, `HUB_CONNECT`, `HUB_URL`, `AGENT_SUDO`, and for Option C `CORAL_SHA256_AMD64`, `CORAL_SHA256_ARM64`, `CORAL_LINK_TOKEN`, `HEAVEN_COMPUTER_ID`) are documented at the top of `installers/setup_heaven.sh`.

## If something goes wrong

Check `/heaven/setup.log` on the Computer:

```sh
cat /heaven/setup.log
```

The script stops at the first problem, and its last line starts with `[coral-setup] FAILED:` and says why. If setup finished but Coral is not responding, check the service log with `sudo journalctl -u coral -n 30 --no-pager`.

To change a setting, put it in front of `sh` on the last line of the pool's script (for example, `CORAL_VERSION=2.1.31 HUB_MODE=view sh "$d/setup_heaven.sh"`). Run the script again on the Computer to apply a change: it keeps your data, your password, and the Hub link.
