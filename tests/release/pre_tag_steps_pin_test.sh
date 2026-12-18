#!/usr/bin/env bash
# pre-tag-steps.sh prints PINNED when the candidate's releases.go has LAST_TAG's digest row, and NO-PIN with exit 1 when it does not (#27534):
# v2.1.30 to v2.1.48 shipped with no row because pin-check.sh was a manual step. A LAST_TAG that is not a plain X.Y.Z is not checked.
set -u
root=$(cd "$(dirname "$0")/../.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/pre-tag-pin-test.XXXXXX") || exit 2
trap 'rm -rf "$T"' EXIT
r="$T/repo"
mkdir -p "$r/tools/devops" "$r/tests/release" "$r/coral-go/internal/machinelaunch" "$T/bin"
cp "$root/tools/devops/pre-tag-steps.sh" "$r/tools/devops/"
: > "$r/tests/release/pre_tag_steps.txt"
printf '#!/bin/sh\nexit 1\n' > "$T/bin/gh"; chmod +x "$T/bin/gh"
cat > "$r/coral-go/internal/machinelaunch/releases.go" <<'GO'
var releaseDigests = map[string]ReleaseDigests{
	"2.0.9": {
		AMD64: "a",
	},
	"2.0.19": {
		AMD64: "a",
	},
}
GO
git -C "$r" init -q && git -C "$r" -c user.email=t@example.invalid -c user.name=t commit -q --allow-empty -m base
git -C "$r" tag v2.0.1
git -C "$r" add -A && git -C "$r" -c user.email=t@example.invalid -c user.name=t commit -q -m rows
fail=0
run() { out=$(PATH="$T/bin:$PATH" bash "$r/tools/devops/pre-tag-steps.sh" "$1" HEAD 2>&1); rc=$?; }
check() { case "$out" in *"$2"*) [ "$rc" = "$3" ] && echo "ok: $1" || { echo "FAIL: $1: exit $rc, want $3"; fail=1; } ;; *) echo "FAIL: $1: no '$2' in: $out"; fail=1 ;; esac; }
git -C "$r" tag v2.0.9 v2.0.1; run v2.0.9; check "pinned LAST_TAG -> PINNED, exit 0" "PINNED    v2.0.9" 0
git -C "$r" tag v2.0.10 v2.0.1; run v2.0.10; check "unpinned LAST_TAG -> NO-PIN, exit 1" "NO-PIN    v2.0.10" 1
case "$out" in *"tools/pin-release-digests.sh 2.0.10"*) echo "ok: NO-PIN names the command" ;; *) echo "FAIL: NO-PIN does not name the command"; fail=1 ;; esac
case "$out" in *DRYRUN*) echo "ok: NO-PIN still prints the dry-run line" ;; *) echo "FAIL: NO-PIN stopped before the dry-run line"; fail=1 ;; esac
run v2.0.1; check "2.0.1 is not 2.0.19 (no prefix match) -> NO-PIN" "NO-PIN    v2.0.1 " 1
git -C "$r" tag v2.0.11-rc1 v2.0.1; run v2.0.11-rc1; case "$out" in *PIN*) echo "FAIL: an rc tag was pin-checked"; fail=1 ;; *) [ "$rc" = 0 ] && echo "ok: rc tag not checked" || { echo "FAIL: rc tag exit $rc"; fail=1; } ;; esac
[ "$fail" = 0 ] && echo "pre_tag_steps_pin_test: ok"
exit "$fail"
