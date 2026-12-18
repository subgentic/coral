#!/usr/bin/env bash
# tools/devops/check_binaries.py (#5444): a range that adds a program or a file over 5 MB is refused; text, a small data file, a PNG
# and an allowlisted path are not. Runs in a throwaway repository under a short /tmp path.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
chk="$root/tools/devops/check_binaries.py"
T=$(mktemp -d /tmp/cbt.XXXX); case "$T" in /tmp/cbt.????) ;; *) echo "bad temp dir"; exit 1;; esac
trap 'rm -rf "$T"' EXIT
cd "$T"; git init -q .; git config user.name t; git config user.email t@example.invalid
# Byte/size behavior uses a fixed empty policy; production allowlist edits
# must not grant exceptions to these synthetic names. Explicit exception cases
# below supply their own fixture through the same override.
printf '# empty test allowlist\n' > "$T/.git/test-allowlist"
export CORAL_BINARY_ALLOWLIST="$T/.git/test-allowlist"
echo base > a.txt; git add a.txt; git commit -qm base; base=$(git rev-parse HEAD)
fail=0
expect() { # name want(0|1) ; runs the check over base..HEAD
  local got=0; python3 -I "$chk" "$base" HEAD >/dev/null 2>&1 || got=1
  [ "$got" = "$2" ] && echo "PASS $1" || { echo "FAIL $1 (exit $got, want $2)"; fail=1; }
  git reset -q --hard "$base"
}
echo text > b.txt; printf '\x89PNG\r\n' > i.png; head -c 100000 /dev/zero > data.bin; git add -A; git commit -qm ok
expect "text, a png header and a zero-filled data file pass" 0
printf '\x7fELF\x02\x01\x01' > routes.test; git add -A; git commit -qm elf
expect "an ELF program is refused" 1
printf '\xcf\xfa\xed\xfe\x07\x00' > tool; git add -A; git commit -qm macho
expect "a Mach-O program is refused" 1
printf '\xca\xfe\xba\xbe\x00' > fat; git add -A; git commit -qm fat
expect "a universal Mach-O program is refused" 1
printf 'MZ\x90\x00' > tool.exe; git add -A; git commit -qm pe
expect "a PE program is refused" 1
head -c 5300000 /dev/zero > big.dat; git add -A; git commit -qm big
expect "a file over 5 MB is refused" 1
git reset -q --hard "$base"
echo q > a.txt; git commit -qam edit
expect "a modified text file passes" 0
# the history is what is pushed, not the net diff
printf '\x7fELF' > p; git add p; git commit -qm addp; git rm -q p; git commit -qm rmp
expect "a program added in one commit and removed in the next is still refused (it would be pushed with the history)" 1
# an allowlisted path lifts the size limit only: a program swapped in under it is still refused (#5444 review)
git reset -q --hard "$base"
printf '# test list\nicon.png\n' > "$T.allow"
head -c 5300000 /dev/zero > icon.png; git add -A; git commit -qm bigicon
got=0; CORAL_BINARY_ALLOWLIST="$T.allow" python3 -I "$chk" "$base" HEAD >/dev/null 2>&1 || got=1
[ "$got" = 0 ] && echo "PASS an allowlisted big image passes" || { echo "FAIL an allowlisted big image"; fail=1; }
git reset -q --hard "$base"
printf '\x7fELF\x02\x01' > icon.png; git add -A; git commit -qm swap
got=0; CORAL_BINARY_ALLOWLIST="$T.allow" python3 -I "$chk" "$base" HEAD >/dev/null 2>&1 || got=1
[ "$got" = 1 ] && echo "PASS a program under an allowlisted path is refused" || { echo "FAIL a program under an allowlisted path"; fail=1; }
rm -f "$T.allow"
git reset -q --hard "$base"
# a commit with no parent (a branch of its own history) is checked too: diff-tree prints nothing for it without --root
git checkout -q --orphan solo; git rm -rfq . ; printf '\x7fELF\x02' > prog; git add prog; git commit -qm solo
got=0; git rev-list HEAD | python3 -I "$chk" --commits >/dev/null 2>&1 || got=1
[ "$got" = 1 ] && echo "PASS a program in a root commit is refused" || { echo "FAIL a program in a root commit"; fail=1; }
git checkout -q -f "$base"
# fat 64 and byte-swapped universal headers
printf '\xca\xfe\xba\xbf\x00' > fat64; git add -A; git commit -qm fat64
expect "a 64-bit universal Mach-O program is refused" 1
# the test-branch map has its own cap (#27796): it passes under 12 MB; over it, or any other path of the same size, is refused, and the
# allowlist does not lift the cap; a program under its name is still refused
fill() { mkdir -p "$(dirname "$2")"; head -c "$1" /dev/zero | tr '\0' ' ' > "$2"; git add -A; git commit -qm fill; } # bytes path (expect resets the tree, folders too)
git reset -q --hard "$base"
fill 10400000 tests/frontend/cdp_file_map.json
expect "the test-branch map under its 12 MB cap passes" 0
fill 13000000 tests/frontend/cdp_file_map.json
expect "the test-branch map over its 12 MB cap is refused" 1
fill 10400000 tests/frontend/other_map.json
expect "another 10 MB file is refused (the cap is for that one path)" 1
fill 10400000 frontend/cdp_file_map.json
expect "the same file name under another folder is refused" 1
printf '# test list\ntests/frontend/cdp_file_map.json\n' > "$T.allow"
fill 13000000 tests/frontend/cdp_file_map.json
got=0; CORAL_BINARY_ALLOWLIST="$T.allow" python3 -I "$chk" "$base" HEAD >/dev/null 2>&1 || got=1
[ "$got" = 1 ] && echo "PASS the allowlist does not lift the map's cap" || { echo "FAIL the allowlist lifted the map's cap"; fail=1; }
rm -f "$T.allow"; git reset -q --hard "$base"
mkdir -p tests/frontend; printf '\x7fELF\x02\x01' > tests/frontend/cdp_file_map.json; git add -A; git commit -qm mapelf
expect "a program under the map's name is refused" 1
exit "$fail"
