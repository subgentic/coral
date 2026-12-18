#!/usr/bin/env bash
# verify-release.sh refuses a program that holds the updater rehearsal's fake identity (internal/updater/testrig, #6290), and the check is wired into the program check.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
script="$here/../../tools/verify-release.sh"
T="$(mktemp -d /tmp/vrfake.XXXXXX)"
trap 'rm -rf "$T"' EXIT
sed -n '/^FAKE_IDENTITY_MARKER=/,/^}/p' "$script" > "$T/helper.sh"
[ -s "$T/helper.sh" ] || { echo "FAIL: helper not found in verify-release.sh" >&2; exit 1; }
# shellcheck disable=SC1090
. "$T/helper.sh"
printf 'ELF....clean binary....' > "$T/clean"
printf 'ELF....https://rehearsal.invalid/coral-promote....' > "$T/mutant"
holds_fake_identity "$T/clean" && { echo "FAIL: a clean program was refused" >&2; exit 1; }
holds_fake_identity "$T/mutant" || { echo "FAIL: a program holding the fake identity was accepted" >&2; exit 1; }
# the marker is the one the rig uses, and the check sits in check_programs
grep -rqF 'rehearsal.invalid' "$here/../../coral-go/internal/updater/testrig/release.go" || { echo "FAIL: the testrig no longer uses the marker: update the check" >&2; exit 1; }
sed -n '/^check_programs()/,/^}/p' "$script" | grep -q 'holds_fake_identity "\$f"' || { echo "FAIL: check_programs does not call holds_fake_identity" >&2; exit 1; }
n="$(grep -c 'holds_fake_identity "' "$script")"
[ "$n" -ge 2 ] || { echo "FAIL: holds_fake_identity is called from $n sites, want check_programs (tarballs and zip) and the DMG" >&2; exit 1; }

# verify_no_fake_identity.sh, the macOS app's copy of the check (release.yml build-macos), passes a package of clean programs, fails one holding the fake identity in any program, and refuses
# an empty package. Merged here from verify_no_fake_identity_test.sh, which nothing ran (task #27579).
mkdir -p "$T/ok" "$T/bad" "$T/none"
# Intentional integration with the shipped program allowlist: the verifier scans these names, so fixture binaries must use names it actually checks.
first="$(grep -vE '^[[:space:]]*(#|$)' "$here/commands.txt" | head -1)"
second="$(grep -vE '^[[:space:]]*(#|$)' "$here/commands.txt" | sed -n 2p)"
[ -n "$first" ] && [ -n "$second" ] || { echo "FAIL: commands.txt needs two programs for this test" >&2; exit 1; }
for d in ok bad; do printf 'ELF....clean program....' > "$T/$d/$first"; printf 'ELF....another clean program....' > "$T/$d/$second"; done
"$here/verify_no_fake_identity.sh" "$T/ok" >/dev/null || { echo "FAIL: verify_no_fake_identity.sh refused a clean package" >&2; exit 1; }
printf 'ELF....https://oidc.rehearsal.invalid....' > "$T/bad/$second"
set +e; out="$("$here/verify_no_fake_identity.sh" "$T/bad" 2>&1)"; rc=$?; set -e
[ "$rc" = 1 ] || { echo "FAIL: verify_no_fake_identity.sh gave exit $rc for a program holding the fake identity, want 1" >&2; exit 1; }
case "$out" in *"$second"*"fake identity"*) ;; *) echo "FAIL: verify_no_fake_identity.sh did not name the program: $out" >&2; exit 1 ;; esac
set +e; "$here/verify_no_fake_identity.sh" "$T/none" >/dev/null 2>&1; rc=$?; set -e
[ "$rc" = 2 ] || { echo "FAIL: verify_no_fake_identity.sh gave exit $rc for an empty package, want 2" >&2; exit 1; }
echo "PASS verify_release_fake_identity: both copies of the check refuse a mutant (verify-release.sh and verify_no_fake_identity.sh), and it is wired into the program check"
