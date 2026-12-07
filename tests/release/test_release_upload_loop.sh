#!/usr/bin/env bash
# Regression for the release job's upload loop. It extracts the real run block
# of the "Create release and upload assets" step from release.yml and runs it
# under the same shell options GitHub Actions uses (bash -eo pipefail), with a
# fake `gh` on PATH and fixture artifacts.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# Intentional workflow integration test: execute the upload block that will ship,
# with fake commands and assets; a copied block would miss live workflow regressions.
WORKFLOW="$ROOT/.github/workflows/release.yml"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Pull the run block out of the workflow step, removing its indentation.
awk '
  /- name: Create release and upload assets/ { in_step = 1; next }
  in_step && /^ *run: \|/ { in_run = 1; next }
  in_run {
    if ($0 ~ /^ *$/) { print ""; next }
    match($0, /^ */)
    if (indent == 0) indent = RLENGTH
    if (RLENGTH < indent) exit
    print substr($0, indent + 1)
  }
' "$WORKFLOW" > "$WORK/step.sh"
grep -q 'gh release upload' "$WORK/step.sh" || { echo "could not extract upload step" >&2; exit 2; }

mkdir -p "$WORK/bin"
cat > "$WORK/bin/gh" <<'GH'
#!/usr/bin/env bash
echo "gh $*" >> "$GH_LOG"
# release view: the release exists unless NO_RELEASE is set; release create fails if FAIL_CREATE is.
if [[ "$1 $2" == "release view" && -n "${NO_RELEASE:-}" ]]; then exit 1; fi
if [[ "$1 $2" == "release create" && -n "${FAIL_CREATE:-}" ]]; then echo "simulated create failure" >&2; exit 1; fi
if [[ "$1 $2" == "release upload" && -n "${FAIL_UPLOAD:-}" && "$4" == *"$FAIL_UPLOAD"* ]]; then
  echo "simulated upload failure for $4" >&2
  exit 1
fi
exit 0
GH
chmod +x "$WORK/bin/gh"
# Fake cosign: sign-blob writes the bundle it is asked for; verify-blob succeeds.
cat > "$WORK/bin/cosign" <<'COSIGN'
#!/usr/bin/env bash
echo "cosign $*" >> "$COSIGN_LOG"
if [[ "$1" == "sign-blob" ]]; then
  while [[ $# -gt 0 ]]; do [[ "$1" == "--bundle" ]] && { : > "$2"; break; }; shift; done
fi
exit 0
COSIGN
chmod +x "$WORK/bin/cosign"
# macOS has shasum, not sha256sum.
if ! command -v sha256sum >/dev/null; then
  printf '#!/usr/bin/env bash\nexec shasum -a 256 "$@"\n' > "$WORK/bin/sha256sum"
  chmod +x "$WORK/bin/sha256sum"
fi

failures=0
# run_case NAME EXPECTED_EXIT EXPECTED_UPLOADS EXPECTED_SIGNATURES FILES... (FAIL_UPLOAD env optional)
run_case() {
  local name="$1" want_exit="$2" want_uploads="$3" want_signs="$4"; shift 4
  local dir="$WORK/case-$name"
  mkdir -p "$dir"
  ( cd "$dir"
    for f in "$@"; do mkdir -p "$(dirname "$f")"; : > "$f"; done
    [ -n "${NO_INSTALL_SH:-}" ] || echo '#!/usr/bin/env bash' > install.sh   # the checkout's install.sh (#14097)
    mkdir -p installers; [ -n "${NO_SETUP_HEAVEN:-}" ] || echo '#!/bin/sh' > installers/setup_heaven.sh   # the checkout's Heaven setup script (#24919)
    # the release body is the tag's RELEASE_NOTES.md section (#16503): the checkout's tool and notes, unless NO_NOTES_SECTION says the notes commit is missing
    mkdir -p tools && cp "$ROOT/tools/release-body.py" tools/release-body.py
    if [ -n "${NO_NOTES_SECTION:-}" ]; then printf '## v9.9.9 — other\n\nx\n' > RELEASE_NOTES.md; else printf '## v0.0.0-test — the test release\n\nnotes for the test @Someone\n' > RELEASE_NOTES.md; fi )
  export GH_LOG="$dir/gh.log"; : > "$GH_LOG"
  export COSIGN_LOG="$dir/cosign.log"; : > "$COSIGN_LOG"
  local rc=0
  ( cd "$dir" && PATH="$WORK/bin:$PATH" PRERELEASE="${PRERELEASE:-false}" BUILD_TAGS="${BUILD_TAGS:-fts5}" GITHUB_REF_NAME=v0.0.0-test GITHUB_SERVER_URL=https://github.com \
      GITHUB_WORKFLOW_REF=subgentic/coral/.github/workflows/release.yml@refs/tags/v0.0.0-test \
      bash --noprofile --norc -eo pipefail "$WORK/step.sh" ) > "$dir/out.log" 2>&1 || rc=$?
  local uploads signs
  uploads="$(grep -c '^gh release upload' "$GH_LOG" || true)"
  signs="$(grep -c '^cosign sign-blob' "$COSIGN_LOG" || true)"
  local exit_ok=0
  if [[ "$want_exit" == "nonzero" ]]; then
    [[ "$rc" -ne 0 ]] && exit_ok=1
  else
    [[ "$rc" -eq "$want_exit" ]] && exit_ok=1
  fi
  if [[ "$exit_ok" -eq 1 && "$uploads" == "$want_uploads" && "$signs" == "$want_signs" ]]; then
    echo "PASS $name (exit=$rc uploads=$uploads signatures=$signs)"
  else
    echo "FAIL $name: exit=$rc (want $want_exit) uploads=$uploads (want $want_uploads) signatures=$signs (want $want_signs)" >&2
    sed 's/^/  | /' "$dir/out.log" >&2
    failures=$((failures + 1))
  fi
}

LINUX=artifacts/coral-linux-amd64/coral-linux-amd64-1.tar.gz
LINUX_ARM=artifacts/coral-linux-arm64/coral-linux-arm64-1.tar.gz
MAC_ARM=artifacts/coral-macos-server-arm64/coral-darwin-arm64-1.tar.gz
MAC_AMD=artifacts/coral-macos-server-amd64/coral-darwin-amd64-1.tar.gz
DMG=artifacts/coral-macos-dmg/Coral.dmg
MSI=artifacts/coral-windows-msi/Coral-1-x64.msi
ZIP=artifacts/coral-windows-portable/Coral-1-x64-portable.zip
ALL=("$LINUX" "$LINUX_ARM" "$MAC_ARM" "$MAC_AMD" "$DMG" "$MSI" "$ZIP")

# Every package present: 7 package uploads + one call with the 7 stable-name copies (#5333) + SHA256SUMS.txt
# + one call with the bundles (5, and the 4 copied for the stable Linux and Mac server tarballs); 5 signatures (the checksums
# and the two Linux and two Mac server tarballs: the copies reuse the bundles and sign nothing).
run_case all-present 0 10 5 "${ALL[@]}"
# Every package is required (Windows is built on every tag; both Linux arches):
# a missing one stops the step before anything is signed.
run_case arm64-missing nonzero 1 0 "$LINUX" "$MAC_ARM" "$MAC_AMD" "$DMG" "$MSI" "$ZIP"
run_case amd64-missing nonzero 0 0 "$LINUX_ARM" "$MAC_ARM" "$MAC_AMD" "$DMG" "$MSI" "$ZIP"
# The two Mac server tarballs are required too (task #23910): there is no release without them.
run_case mac-arm64-missing nonzero 2 0 "$LINUX" "$LINUX_ARM" "$MAC_AMD" "$DMG" "$MSI" "$ZIP"
run_case mac-amd64-missing nonzero 3 0 "$LINUX" "$LINUX_ARM" "$MAC_ARM" "$DMG" "$MSI" "$ZIP"
run_case windows-missing nonzero 5 0 "$LINUX" "$LINUX_ARM" "$MAC_ARM" "$MAC_AMD" "$DMG"
# A failed upload fails the step, before signing.
FAIL_UPLOAD=Coral.dmg run_case upload-fails nonzero 5 0 "${ALL[@]}"

# #3855: the release is created only when gh release view says it doesn't exist; a re-run keeps it.
# A failed create fails the step at once (it used to be "|| true", and the upload failed later).
creates() { grep -c '^gh release create' "$WORK/case-$1/gh.log" || true; }
[[ "$(creates all-present)" == 0 ]] || { echo "FAIL all-present: an existing release was created again" >&2; failures=$((failures + 1)); }
NO_RELEASE=1 run_case new-release 0 10 5 "${ALL[@]}"
# Every release is created as a pre-release that is not "latest" (#5551: the operator approves it later), whatever PRERELEASE says.
[[ "$(creates new-release)" == 1 ]] && grep -q -- '^gh release create .*--prerelease --latest=false' "$WORK/case-new-release/gh.log" || { echo "FAIL new-release: want one create, as a pre-release that is not latest" >&2; failures=$((failures + 1)); }
NO_RELEASE=1 PRERELEASE=true run_case new-prerelease 0 10 5 "${ALL[@]}"
grep -q -- '^gh release create .*--prerelease --latest=false' "$WORK/case-new-prerelease/gh.log" || { echo "FAIL new-prerelease: created without --prerelease --latest=false" >&2; failures=$((failures + 1)); }
NO_RELEASE=1 FAIL_CREATE=1 run_case create-fails nonzero 0 0 "${ALL[@]}"

# The Mac server tarballs (task #23910) are listed in SHA256SUMS.txt under both names and get a Sigstore bundle under both.
for n in coral-darwin-arm64-1.tar.gz coral-darwin-amd64-1.tar.gz coral-darwin-arm64.tar.gz coral-darwin-amd64.tar.gz; do
  grep -q "  $n\$" "$WORK/case-all-present/SHA256SUMS.txt" || { echo "FAIL all-present: SHA256SUMS.txt does not list $n" >&2; failures=$((failures + 1)); }
done
for n in coral-darwin-arm64-1.tar.gz.sigstore.json coral-darwin-arm64.tar.gz.sigstore.json coral-darwin-amd64.tar.gz.sigstore.json; do
  [ -e "$WORK/case-all-present/$n" ] || { echo "FAIL all-present: no bundle $n" >&2; failures=$((failures + 1)); }
done
# install.sh is a release asset (#14097): listed in SHA256SUMS.txt under its own name and uploaded with the stable-name copies; a checkout without it stops the step like any missing package (windows-missing).
grep -q '  install.sh$' "$WORK/case-all-present/SHA256SUMS.txt" || { echo "FAIL all-present: SHA256SUMS.txt does not list install.sh" >&2; failures=$((failures + 1)); }
grep -q '^gh release upload .*stable/install.sh' "$WORK/case-all-present/gh.log" || { echo "FAIL all-present: install.sh was not uploaded" >&2; failures=$((failures + 1)); }
NO_INSTALL_SH=1 run_case install-sh-missing nonzero 0 0 "${ALL[@]}"
# setup_heaven.sh is a release asset too (#24919): listed in SHA256SUMS.txt, uploaded with the stable-name copies; a checkout without it stops the step before anything is uploaded.
grep -q '  setup_heaven.sh$' "$WORK/case-all-present/SHA256SUMS.txt" || { echo "FAIL all-present: SHA256SUMS.txt does not list setup_heaven.sh" >&2; failures=$((failures + 1)); }
grep -q '^gh release upload .*stable/setup_heaven.sh' "$WORK/case-all-present/gh.log" || { echo "FAIL all-present: setup_heaven.sh was not uploaded" >&2; failures=$((failures + 1)); }
NO_SETUP_HEAVEN=1 run_case setup-heaven-missing nonzero 0 0 "${ALL[@]}"
# the release body comes from RELEASE_NOTES.md, never --generate-notes (#16503): a tag with no section stops the step before the release is created or anything is uploaded
NO_NOTES_SECTION=1 run_case notes-section-missing nonzero 0 0 "${ALL[@]}"
grep -q '^gh release create .*--notes-file' "$WORK/case-new-release/gh.log" || { echo "FAIL new-release: the release was not created with --notes-file" >&2; failures=$((failures + 1)); }
! grep -q -e '--generate-notes' "$WORK/case-new-release/gh.log" || { echo "FAIL new-release: the release was created with --generate-notes" >&2; failures=$((failures + 1)); }

# The Coral For Dropbox tier is gone (#15075): a stale dropboxers build tag no longer drops the MSI, so a release with no MSI in the artifacts stops the step like any missing package (windows-missing).
BUILD_TAGS=fts5,dropboxers NO_RELEASE=1 PRERELEASE=true run_case old-tier-needs-msi nonzero 5 0 "$LINUX" "$LINUX_ARM" "$MAC_ARM" "$MAC_AMD" "$DMG" "$ZIP"

if [[ "$failures" -ne 0 ]]; then
  echo "$failures case(s) failed" >&2
  exit 1
fi
echo "release upload loop regression: all cases passed"
