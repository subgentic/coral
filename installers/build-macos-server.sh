#!/usr/bin/env bash
# build-macos-server.sh: the Mac SERVER tarball a hub unpacks on a Mac it sets up over SSH (task #23910, the design of #23896).
#
#   installers/build-macos-server.sh ARCH VERSION SLICE_DIR OUT_DIR
#
#   ARCH       arm64 or amd64
#   SLICE_DIR  the build-macos-<arch> slice (dist/macos-<arch>): the command-line programs, tmux-payload/{bin,terminfo,licenses} and licenses/
#   OUT_DIR    where coral-darwin-<arch>-<version>.tar.gz is written
#
# The tarball is made ONLY from files that were signed here (hardened runtime, the release identity) and that Apple's notary service accepted. A missing signing
# or notary variable stops the script before anything is made: there is no unsigned Mac tarball. Bare binaries cannot be stapled, so the notarization is the
# check of the submitted zip: its log must say "status: Accepted".
# Environment (all required): SIGNING_IDENTITY, APPLE_ID, APPLE_TEAM_ID, APPLE_APP_PASSWORD, COMMANDS (the program list of tests/release/commands.txt, space-separated).
# The package is flat like the Linux one: the programs, tmux, terminfo/ (beside the executable, where internal/tmux looks), licenses/ and tmux-licenses/. No GUI program, no link.
set -euo pipefail
arch=${1:?ARCH} version=${2:?VERSION} slice=${3:?SLICE_DIR} out=${4:?OUT_DIR}
case "$arch" in arm64) want=arm64 ;; amd64) want=x86_64 ;; *) echo "build-macos-server: ARCH is arm64 or amd64" >&2; exit 2 ;; esac
for v in SIGNING_IDENTITY APPLE_ID APPLE_TEAM_ID APPLE_APP_PASSWORD COMMANDS; do
  [ -n "${!v:-}" ] || { echo "build-macos-server: $v is required: there is no unsigned Mac server tarball" >&2; exit 1; }
done
[[ "$version" =~ ^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-[A-Za-z0-9.]{1,32})?$ ]] || { echo "build-macos-server: bad version $version" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
stage=$(mktemp -d "${TMPDIR:-/tmp}/coral-macserver.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
pkg="$stage/pkg"; mkdir -p "$pkg" "$out"
out=$(cd "$out" && pwd) # absolute: the tarball is written from inside "$pkg", and the workflow passes a relative OUT_DIR (dist/server)
for cmd in $COMMANDS; do
  cp "$slice/$cmd" "$pkg/$cmd"
done
cp "$slice/tmux-payload/bin/tmux" "$pkg/tmux"
cp -R "$slice/tmux-payload/terminfo" "$pkg/terminfo"
cp -R "$slice/tmux-payload/licenses" "$pkg/tmux-licenses"
cp -R "$slice/licenses" "$pkg/licenses"
bash "$root/tests/release/verify_notices.sh" "$pkg/licenses" $(for c in $COMMANDS; do echo "$pkg/$c"; done)
# each program is a thin binary of the architecture it is named for
for f in $COMMANDS tmux; do
  [ "$(lipo -archs "$pkg/$f")" = "$want" ] || { echo "build-macos-server: $f is not a thin $want binary" >&2; exit 1; }
  chmod 755 "$pkg/$f"
done
# sign every program (hardened runtime, the release identity), then verify
for f in $COMMANDS; do
  codesign --force --options runtime --sign "$SIGNING_IDENTITY" --entitlements "$root/entitlements.plist" "$pkg/$f"
done
codesign --force --options runtime --sign "$SIGNING_IDENTITY" "$pkg/tmux"
for f in $COMMANDS tmux; do
  codesign --verify --strict --verbose=2 "$pkg/$f"
  codesign -dv "$pkg/$f" 2>&1 | grep -q 'flags=.*runtime' || { echo "build-macos-server: hardened runtime missing on $f" >&2; exit 1; }
done
# notarize the signed files; only an Accepted submission may ship
(cd "$pkg" && ditto -c -k . "$stage/notarize.zip")
xcrun notarytool submit "$stage/notarize.zip" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_PASSWORD" --wait --timeout 30m | tee "$stage/notarize.log"
grep -q "status: Accepted" "$stage/notarize.log" || { echo "::error::Apple's notary service did not accept the $arch Mac server files" >&2; exit 1; }
# the tarball: no resource-fork files (COPYFILE_DISABLE), flat, no link
tgz="$out/coral-darwin-$arch-$version.tar.gz"
(cd "$pkg" && COPYFILE_DISABLE=1 tar czf "$tgz" .)
if tar -tzf "$tgz" | grep -E '(^|/)\._'; then echo "build-macos-server: a ._ member is in the tarball" >&2; exit 1; fi
if tar -tvzf "$tgz" | grep -E '^[lh]'; then echo "build-macos-server: a link is in the tarball" >&2; exit 1; fi
echo "build-macos-server: wrote $tgz"
