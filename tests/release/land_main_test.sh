#!/usr/bin/env bash
# tools/devops/land-main.sh (#26955): it reads origin/main, never the local main, and takes a notes commit a few commits below a test-only top commit.
# A throwaway bare origin and a clone per case; no network.
set -uo pipefail
export CORAL_TELEMETRY_DISABLED=1 # nothing here runs Coral, but the telemetry census wants it on every script that names the repository
root="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$root/tools/devops/land-main.sh"
fail=0
ok() { [ "$2" = "$3" ] && echo "PASS $1" || { echo "FAIL $1 (got '$2', want '$3')"; fail=1; }; }
BASE="$(mktemp -d /tmp/lmt.XXXX)"; case "$BASE" in /tmp/lmt.????) ;; *) echo "bad temp folder"; exit 1 ;; esac
trap 'rm -rf "$BASE"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
n=0
mkrepo() { # sets D (a work clone, its origin's main at OLD)
  n=$((n + 1)); D="$BASE/r$n/work"
  git init -q --bare -b main "$BASE/r$n/origin.git"; git clone -q "$BASE/r$n/origin.git" "$D" 2>/dev/null
  git -C "$D" symbolic-ref HEAD refs/heads/main
  put RELEASE_NOTES.md one; put coral-go/a.go one; OLD=$(commit base); git -C "$D" push -q origin HEAD:main
  git -C "$D" checkout -q --detach
}
put() { mkdir -p "$D/$(dirname "$1")"; printf '%s\n' "$2" > "$D/$1"; }
commit() { git -C "$D" add -A; git -C "$D" commit -q -m "$1"; git -C "$D" rev-parse HEAD; }
tree() { git -C "$D" rev-parse "$1^{tree}"; }
origin_main() { git -C "$D" ls-remote origin refs/heads/main | cut -f1; }
land() { ( cd "$D" && bash "$SCRIPT" "$@" ) > "$BASE/out" 2>&1; }
refused() { # case name, the words the refusal must hold, then the script's arguments
  local name="$1" words="$2"; shift 2
  land "$@"; ok "$name: refused" "$?" 1
  ok "$name: says why" "$(grep -c -- "$words" "$BASE/out")" 1
  ok "$name: origin's main did not move" "$(origin_main)" "$OLD"
}

mkrepo; put coral-go/a.go two; G=$(commit code); put RELEASE_NOTES.md two; C=$(commit notes)
# the local main is far behind and holds someone's file edit: neither is read or written
git -C "$D" branch -q -f main "$OLD"; echo mine > "$D/untracked.txt"
land "$OLD" "$C" "$(tree "$G")"; ok "notes on top: landed" "$?" 0
ok "notes on top: origin's main is the target" "$(origin_main)" "$C"
ok "notes on top: the local main is left alone" "$(git -C "$D" rev-parse main)" "$OLD"
ok "notes on top: the file is left alone" "$(cat "$D/untracked.txt")" mine

mkrepo; put coral-go/a.go two; G=$(commit code); put RELEASE_NOTES.md two; commit notes >/dev/null
put tests/frontend/a_browser.test.js w; commit t1 >/dev/null; put coral-go/a_test.go w; commit t2 >/dev/null; put coral-go/x/testdata/f w; C=$(commit t3)
land "$OLD" "$C" "$(tree "$C")"; ok "tests above the notes: landed" "$?" 0
ok "tests above the notes: origin's main is the tagged commit" "$(origin_main)" "$C"

mkrepo; put RELEASE_NOTES.md two; N=$(commit notes); put tests/frontend/a.test.mjs w; C=$(commit t1)
refused "tests above the notes, gate on the tree below them" "the gate must have run on the target itself" "$OLD" "$C" "$(tree "$N")"

mkrepo; put RELEASE_NOTES.md two; commit notes >/dev/null; put coral-go/a.go three; commit code >/dev/null; put tests/a.test.mjs w; C=$(commit t1)
refused "code above the notes" "more than tests changed above the notes commit: coral-go/a.go" "$OLD" "$C" "$(tree "$C")"

mkrepo; put RELEASE_NOTES.md two; commit notes >/dev/null; put tests/release/release_provenance.py w; C=$(commit t1)
refused "a release check above the notes" "tests/release/release_provenance.py" "$OLD" "$C" "$(tree "$C")"

mkrepo; put coral-go/a.go two; C=$(commit code)
refused "no notes commit" "no notes-only commit is within 10 commits" "$OLD" "$C" "$(tree "$C")"

mkrepo; put coral-go/a.go two; commit code >/dev/null; put RELEASE_NOTES.md two; C=$(commit notes)
refused "another gated tree" "the parent's tree is not the gated tree" "$OLD" "$C" "$(tree "$OLD")"

mkrepo; put coral-go/a.go two; G=$(commit code); put RELEASE_NOTES.md two; C=$(commit notes)
git -C "$D" push -q origin "$G:refs/heads/main"; moved="$G"
land "$OLD" "$C" "$(tree "$G")"; ok "origin moved: refused" "$?" 1
ok "origin moved: says why" "$(grep -c 'origin/main moved' "$BASE/out")" 1
ok "origin moved: main stays where the other landing put it" "$(origin_main)" "$moved"

exit "$fail"
