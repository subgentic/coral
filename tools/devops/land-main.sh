#!/usr/bin/env bash
# tools/devops/land-main.sh BASE TARGET GATEDTREE: fast-forward origin's main from BASE to TARGET (#4605). Run it from any worktree: it reads
# origin/main, never the local main, and touches no checkout (#26955). origin/main must be BASE, and one of these must hold:
#   - TARGET is a notes-only commit whose parent's tree is GATEDTREE (the tree the gate tested); or
#   - the gate ran on TARGET itself (its tree is GATEDTREE), a notes-only commit sits at most 10 commits below it, and what lies between is test-only
#     (tests/ other than the release checks in tests/release/, *_test.go, testdata/).
set -euo pipefail
. "$(dirname "$0")/lib.sh"
git fetch -q origin
base=$(git rev-parse --verify "$1^{commit}"); C=$(git rev-parse --verify "$2^{commit}"); gated=$3
[ "$(git rev-parse origin/main)" = "$base" ] || die "origin/main moved"
git merge-base --is-ancestor "$base" "$C" || die "not a fast-forward"
notes_only() { [ "$(git diff --no-renames --name-only "$1^" "$1")" = RELEASE_NOTES.md ]; }
if notes_only "$C"; then
  [ "$(git rev-parse "$C^^{tree}")" = "$gated" ] || die "the parent's tree is not the gated tree"
else
  N=
  for c in $(git rev-list --first-parent -n 11 "$base..$C"); do if notes_only "$c"; then N=$c; break; fi; done
  [ -n "$N" ] || die "the top commit is not notes-only, and no notes-only commit is within 10 commits below it"
  other=$(git diff --no-renames --name-only "$N" "$C" | awk '/^tests\/release\// || !(/^tests\// || /_test\.go$/ || /(^|\/)testdata\//)')
  [ -z "$other" ] || die "more than tests changed above the notes commit: $(echo $other)"
  [ "$(git rev-parse "$C^{tree}")" = "$gated" ] || die "test commits sit above the notes commit, so the gate must have run on the target itself: its tree is not the gated tree"
  echo "notes commit ${N:0:10}, test-only commits above it"
fi
check_binaries "$base" "$C"   # the landing refuses a program or a 5 MB file (#5444)
git push -q origin "$C:refs/heads/main"
echo "origin/main is now $(git rev-parse --short "$C")"
