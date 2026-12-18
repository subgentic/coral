# tests/release

Checks the release workflow and the release manager run on packages.

## smoke_linux.sh: the release smoke of a Linux tarball

release.yml runs it on each architecture's own native runner right after the tarball is made, so the file that is published is the file that is tested
(`linux-runner-dryrun.yml` runs it on the dry-run tarball); by hand: `tests/release/smoke_linux.sh dist/coral-linux-amd64-1.4.130.tar.gz --version 1.4.130 [--keep]`.
It uses a fresh HOME and data folder under `/tmp/coral-linsmoke.*`, a random port, `CORAL_CLOUD_URL=off`, the stand-in CLI
(`smoke_macos/standin_cli.py`, shared), the PIDs it recorded for every stop, one table and a non-zero exit naming the failing item.

| Item | What it checks |
|---|---|
| 1 package | the tarball unpacks inside its folder (no absolute or `..` names); every program of `commands.txt` is there, executable, and an ELF for this machine (amd64 or arm64) |
| 2 version | `coral --version` prints the version given with `--version` |
| 3 serve | `/api/health` and the dashboard page answer, the live list answers 200 with the key and 401 without, and the port listens on loopback only |
| 4 launch | a launch with no agent type starts the stand-in under the pty backend; its hooks make it `waiting: question`; the question is answered through the API (toggles read back from its terminal, Submit); it received exactly the boxes ticked |
| 5 stop | SIGTERM stops the server within 20 s (exit status 0 or 143), its port is closed, and the stand-in, which exits when its terminal closes as a real CLI does, is gone within 5 s |

Needs Linux, bash, curl, python3 and tar. The stand-in ends when its terminal goes: an agent that never reads its terminal can outlive a stopped server
(its parent shell is killed, it is orphaned and ignores the SIGHUP the server's own `signal.Ignore` handed down), which is not a failure of this check.

**A smoke failure on a tag is fixed forward in the next version** (#5306): the failing item names what to fix, the tag is never re-used or re-tagged (the `v*` tags cannot be moved), and the step is never re-run by hand to get past it.

## smoke_windows.ps1: the release smoke of the Windows build

`tests/release/smoke_windows.ps1 -Zip Coral-<version>-x64-portable.zip [-Msi Coral-<version>-x64.msi] -Version <version> [-StandIn <exe>]` runs the shipped programs from the portable ZIP in an isolated data folder under strict local auth with `--cloud-url off`: `/api/health` is 200 and a request with no credential is 401, `coral api-key` and a keyed request, `coral-board` joins, posts and reads as a person, `coral setup-code` prints a code, the ZIP holds every program of `commands.txt` and `gui_commands.txt` (each a 64-bit Windows executable) and `coral.exe --version` prints the version, with `-StandIn` a launch starts the stand-in under the pty backend and its process runs, and with `-Msi` the MSI is installed silently into a scratch folder, holds the programs, runs, and uninstalls. The server is stopped with Ctrl+C first, its port closes and no agent process is left. The release workflow runs it on the Windows build and `windows-runner-dryrun.yml` runs it by hand.

**Run it only on an ephemeral CI runner.** The MSI step changes the machine's PATH and writes the EULA marker (it removes both again), so it is not for a developer's own computer; the ZIP-only checks have no such effect.

As with the macOS and Linux smokes, a failure on a tag is fixed forward in the next version (#5306): the tag is never re-used and the step is never re-run by hand to get past it.

## upgrade_windows.ps1: the real Windows upgrade from the previous release

`tests/release/upgrade_windows.ps1 -OldMsi Coral-<old>-x64.msi -NewMsi Coral-<new>-x64.msi -OldVersion <old> -NewVersion <new> [-SumsFile SHA256SUMS.txt] [-DryRun]`, the Windows counterpart of the Go upgrade tests in `coral-go/internal/updater/apply` (#162, #167; the hand-run `upgrade_linux.sh` and `upgrade_macos.sh` were removed by task #27579: `update_real_linux.sh` and `update_real.sh` cover the Linux and macOS chains). It runs `coral-go/internal/updater/apply/windows_real_test.go` with the two releases' MSIs: the previous release is installed per machine, the new one is staged as the updater stages it and goes through the real `apply.RunMSI` with the real Windows Installer, and the rollback is exercised for real. Scenarios: old to new (a major upgrade, the new `coral.exe --version`, the high-water mark moved, and `msiexec /qb!-` starts no Coral by itself); a tampered package refused before Windows Installer is asked anything; a click that is not for what is staged refused; a new release that does not stay up rolled back (the new product removed, the previous MSI installed again). Coral is never started and no message box is shown (a runner has no tray to supervise it); the health check's answer is the scenario's, since a release MSI cannot be made to fail to start.

It **installs and removes software**, so it refuses to run unless the machine is a GitHub-hosted runner (`RUNNER_ENVIRONMENT=github-hosted`; a self-hosted one, which can be someone's own machine, needs `-ThrowawayMachine`), only as an administrator (so Windows Installer asks no consent), and never when a Coral is installed (HKLM, WOW6432 or HKCU). Any skipped scenario fails it. `-DryRun` checks all of that and the packages and prints the command without installing. The Windows apply stays off in releases (`applyEnabledWindows` in `cmd/coral-update/apply_switch.go`); this drives `RunMSI` directly. It is not wired into `release.yml` (the Linux and macOS upgrade tests are not either). `.github/workflows/windows-upgrade-real.yml` runs it on a `windows-latest` runner, **manually only** (`workflow_dispatch`, never on a push, tag or schedule): it downloads the chosen (default: two newest) published releases' MSIs and `SHA256SUMS.txt` with their Sigstore bundles, verifies the checksums against release.yml's signing identity at each tag, runs the script, and uploads the msiexec and apply logs as the `windows-upgrade-logs` artifact. `contents: read` only, no secrets, actions pinned by commit.

## The stripped dashboard (#6208)

A release embeds the dashboard's JS and CSS already minified (1.4 MB less per binary): each build job runs `go run ./tools/strip-static` in `coral-go` (a fresh owner-only temp folder; the overlay's path is the only thing on stdout), passes it to its `go build` commands as `-overlay`, and deletes the folder by its exact path with `-clean`. It is the build lines that carry the flag, never `GOFLAGS`, so `go test` and `go vet` still read the real tree; the source tree is never written. `trimpath_census_test.py` fails any release or installer build without `-overlay`, `verify_standard_bundle.sh/.ps1` fail a server binary that still holds a source comment (`strip_marker.txt`, kept in the source by a Go test), and `CORAL_STRIP_STATIC=1` makes `tests/frontend/run_cdp_suites.mjs` build the way a release does (the gate's `stripped` job runs Settings, chat and launch suites that way). `CORAL_NO_MINIFY=1` needs a source build (`make dev`).

## update_real_linux.sh: the auto-update chain on Linux with real releases (#9192, Goal #65)

The Linux twin of `update_real.sh`: FROM's tarball is installed in a folder of its own, run with a fresh `HOME` and data folder (`env -i`, a random port, `CORAL_CLOUD_URL=off`, telemetry off, the stand-in agent CLI),
and FROM's own updater finds, verifies and stages TO on GitHub, then installs it the way a person does, with a tmux agent running through it.

```bash
tests/release/update_real_linux.sh --from v2.0.0 --to v2.0.0                       # the dry run: the updater says up to date, nothing staged (safe anywhere)
tests/release/update_real_linux.sh --from v1.4.168 --to v2.0.0 --throwaway-machine  # the whole chain, on a VM or a GitHub-hosted runner only
```

Items: 1 download (sha256 against `SHA256SUMS.txt`, every program of `commands.txt`), 2 start, 3 find (staged and verified by FROM's updater), 4 ask (an API key and an agent's token are refused),
then, only with `--throwaway-machine` or on a GitHub-hosted runner: 5 apply (the person's request installs TO and Coral comes back from its run record), 6 install (`coral --version`, `coral-update` and every
program byte for byte TO's own tarball), 7 tmux (the agent's session and pane process survive), 8 settled. Needs Linux (amd64 or arm64), curl, python3, tar and sha256sum, and go or `PERSON_CALL=` a built
`internal/updater/testrig/cmd/person-call`. Run once on an arm64 VM: v2.0.0 to itself (items 1 to 3, 4 to 8 skipped as designed) and v1.4.168 to v2.0.0 (all eight PASS).
