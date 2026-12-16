#!/usr/bin/env bash
# tools/devops/cask.sh (#26955): the cask commit is made on origin/main whatever the local main is. A throwaway bare origin and a stand-in gh; no network.
set -uo pipefail
export CORAL_TELEMETRY_DISABLED=1 # nothing here runs Coral, but the telemetry census wants it on every script that names the repository
root="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$root/tools/devops/cask.sh"
fail=0
ok() { [ "$2" = "$3" ] && echo "PASS $1" || { echo "FAIL $1 (got '$2', want '$3')"; fail=1; }; }
BASE="$(mktemp -d /tmp/ckt.XXXX)"; case "$BASE" in /tmp/ckt.????) ;; *) echo "bad temp folder"; exit 1 ;; esac
trap 'rm -rf "$BASE"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
new=$(printf 'b%.0s' $(seq 64)); old=$(printf 'a%.0s' $(seq 64))
mkdir -p "$BASE/bin"
cat > "$BASE/bin/gh" <<STUB
#!/usr/bin/env bash
case "\$2" in
  */releases/tags/v2.0.0) echo "sha256:$new" ;;
  */contents/Casks/coral.rb) printf '  sha256 "$new"\n' | base64 ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$BASE/bin/gh"
D="$BASE/work"
git init -q --bare -b main "$BASE/origin.git"; git clone -q "$BASE/origin.git" "$D" 2>/dev/null; git -C "$D" symbolic-ref HEAD refs/heads/main
mkdir -p "$D/Casks"; printf 'cask "coral" do\n  version "1.0.0"\n  sha256 "%s"\nend\n' "$old" > "$D/Casks/coral.rb"
git -C "$D" add -A; git -C "$D" commit -q -m one; OLD=$(git -C "$D" rev-parse HEAD); git -C "$D" push -q origin HEAD:main
echo two > "$D/f"; git -C "$D" add -A; git -C "$D" commit -q -m two; NEW=$(git -C "$D" rev-parse HEAD); git -C "$D" push -q origin HEAD:main
# the local main is behind origin's, and the checkout's cask is edited: neither is read or written
git -C "$D" checkout -q --detach; git -C "$D" branch -q -f main "$OLD"; echo "# mine" >> "$D/Casks/coral.rb"
origin_main() { git -C "$D" ls-remote origin refs/heads/main | cut -f1; }
cask() { ( cd "$D" && PATH="$BASE/bin:$PATH" bash "$SCRIPT" "$@" ) > "$BASE/out" 2>&1; }

cask 2.0.0 "$OLD"; ok "a ref that is not origin's main: refused" "$?" 1
ok "a ref that is not origin's main: nothing pushed" "$(origin_main)" "$NEW"

cask 2.0.0; rc=$?; ok "the cask commit is made" "$rc" 0
[ "$rc" = 0 ] || cat "$BASE/out"
C=$(origin_main)
ok "it sits on origin's main" "$(git -C "$D" rev-parse "$C^")" "$NEW"
ok "only the cask changed" "$(git -C "$D" diff --name-only "$NEW" "$C")" Casks/coral.rb
ok "version and sha256" "$(git -C "$D" show "$C:Casks/coral.rb" | grep -c -e '^  version "2.0.0"$' -e "^  sha256 \"$new\"\$")" 2
ok "the local main is left alone" "$(git -C "$D" rev-parse main)" "$OLD"
ok "the checkout's edit is left alone" "$(tail -1 "$D/Casks/coral.rb")" "# mine"
ok "the throwaway worktree is gone" "$(git -C "$D" worktree list | wc -l | tr -d ' ')" 1

exit "$fail"
