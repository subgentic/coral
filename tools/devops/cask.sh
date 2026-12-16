#!/usr/bin/env bash
# tools/devops/cask.sh VER [REF]: one "cask: Coral VER" commit on main (#4605). The DMG's sha256 is GitHub's digest of the
# published DMG and is compared with the Homebrew tap's (the release workflow updates the tap). The commit is made in a
# throwaway worktree on REF (default origin/main, and it must be what origin's main is) and pushed. Run it from any worktree: the local main and
# the checkouts are not read or touched (#26955).
set -euo pipefail
. "$(dirname "$0")/lib.sh"
V=${1:?usage: cask.sh VER [REF]}
REPO=$(git rev-parse --git-common-dir); REPO=$(cd "$REPO" && pwd)
git fetch -q origin
BASE=$(git rev-parse --verify "${2:-origin/main}^{commit}"); [ "$(git rev-parse origin/main)" = "$BASE" ] || die "origin/main is not ${2}"
# GitHub's own digest of the published DMG (release metadata): no download, so it adds nothing to the counts (#4936).
SHA=$(gh api "repos/$(release_home_current)/releases/tags/v$V" -q ".assets[] | select(.name == \"Coral.v$V.dmg\") | .digest" | sed 's/^sha256://')
[[ "$SHA" =~ ^[0-9a-f]{64}$ ]] || die "no sha256 digest for Coral.v$V.dmg in v$V's release"
TAP=$(gh api repos/$(release_tap_repo)/contents/Casks/coral.rb -q .content | base64 -d | awk -F'"' '/^  sha256 /{print $2}')
[ "$TAP" = "$SHA" ] && echo "tap matches $SHA" || echo "NOTE: the tap's sha256 $TAP differs from the release's $SHA"
W=$(mktemp -d /tmp/cask.XXXX)/wt
git worktree add -q --detach "$W" "$BASE"
trap 'git --git-dir="$REPO" worktree remove --force "$W" 2>/dev/null || true' EXIT
cd "$W"
echo "cask was $(awk -F'"' '/^  version /{print $2}' Casks/coral.rb)"
[ "$(grep -cE '^  version "[0-9.]+"$' Casks/coral.rb)" = 1 ] && [ "$(grep -cE '^  sha256 "[0-9a-f]{64}"$' Casks/coral.rb)" = 1 ] || die "version or sha256 line not found"
sed -i.bak -e "s/^  version \"[0-9.]*\"$/  version \"$V\"/" -e "s/^  sha256 \"[0-9a-f]\{64\}\"$/  sha256 \"$SHA\"/" Casks/coral.rb && rm -f Casks/coral.rb.bak
[ "$(git diff --name-only)" = Casks/coral.rb ] || die "unexpected change"
git add Casks/coral.rb
git "${IDENT[@]}" commit -q -m "cask: Coral $V

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
C=$(git rev-parse HEAD)
git push -q origin "$C:refs/heads/main"
echo "origin/main is now $(git rev-parse --short "$C"): cask: Coral $V"
