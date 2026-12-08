---
title: "Run Coral on a Heaven Computer"
description: "Start a Heaven cloud computer with Coral running, sign in at its own web address, link it to Coral Hub with one approval, and run agents on it."
---

# Run Coral on a Heaven Computer

[Heaven](https://heaven.dev) rents cloud computers that start in seconds. Give a Heaven pool the short script below and every Computer you create in it starts with Coral installed and running. You need a Heaven account and a Coral Hub account (app.coralhub.dev, or your own Hub). It takes about ten minutes.

The script downloads `setup_heaven.sh` from the latest Coral release on GitHub, checks it against the release's `SHA256SUMS.txt` (it stops if they differ), and runs it as the Computer's login user, with `sudo`. **Read the full script before you run it:** it is `installers/setup_heaven.sh` in the Coral repository, at [github.com/subgentic/coral/blob/main/installers/setup_heaven.sh](https://github.com/subgentic/coral/blob/main/installers/setup_heaven.sh), and a release attaches the same file.

!!! note "Using the script accepts Coral's Terms of Service"
    To decline, put `ACCEPT_TERMS=no` in front of `sh` on the script's last line. Coral is then installed but does not start until you accept the Terms over SSH.

!!! warning "A Coral sign-in is a shell on the Computer"
    Whoever signs in to Coral can run commands on the Computer. Keep the Computer's website private in Heaven (its default) and choose a long password.

## 1. Give the script to a pool

In Heaven's dashboard, open your pool (or choose **New pool**), open its **Settings** tab, and under **Defaults** paste this as the setup script:

```sh
#!/bin/sh
set -eu
d=$(mktemp -d)
u=https://github.com/subgentic/coral/releases/latest/download
curl -fsSL "$u/setup_heaven.sh" -o "$d/setup_heaven.sh"
curl -fsSL "$u/SHA256SUMS.txt" -o "$d/SHA256SUMS.txt"
(cd "$d" && grep '  setup_heaven.sh$' SHA256SUMS.txt | sha256sum -c -)
sh "$d/setup_heaven.sh"
```

## 2. Create a Computer

Open the pool's **Computers** tab and choose **New Computer**. Setup takes about a minute. Its output is in `/heaven/setup.log` on the Computer.

## 3. Sign in

Open a shell on the Computer and ask for the one-time setup code:

```sh
ssh my-coral@heaven.dev
coral setup-code
```

Open `https://my-coral.heaven.dev` (use your Computer's name), sign in to Heaven if it asks, then type the code and a new password in Coral.

## 4. Approve the Computer in your Hub

```sh
grep 'To connect' /heaven/setup.log
```

Open the link on that line in a browser where you are signed in to your Hub, and approve. You do this once; the Computer reconnects by itself after that. The Computer then shows in your Hub next to your other computers, where you can start agents and teams on it.

## If something goes wrong

`cat /heaven/setup.log`. The script stops at the first problem, and its last line starts with `[coral-setup] FAILED:` and says why. To change a setting, put it in front of `sh` on the last line of the pool's script, for example `HUB_MODE=view sh "$d/setup_heaven.sh"`; the settings and what they mean are at the top of the script. Run the script again on the Computer to apply a change: it keeps your data, your password and the Hub link.
