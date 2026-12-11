#!/bin/bash
# Build coral-go Linux portable tarball
#
# Usage: ./installers/build-linux.sh [version] [amd64|arm64]
#   Set CORAL_TIER=dev to select build tier. Default: prod.
#   The architecture defaults to amd64; arm64 cross-compiles (CGO is off).
# Output: installers/dist/coral-linux-<arch>-<version>.tar.gz

set -euo pipefail

VERSION="${1:-dev}"
ARCH="${2:-amd64}"
case "$ARCH" in amd64|arm64) ;; *) echo "architecture must be amd64 or arm64" >&2; exit 2 ;; esac
CORAL_TIER="${CORAL_TIER:-}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
GO_DIR="$PROJECT_DIR/coral-go"
DIST_DIR="$SCRIPT_DIR/dist"
BUILD_DIR="$DIST_DIR/coral-linux"

echo "==> Building coral-go for Linux (${ARCH}) v${VERSION}"

# Build tags — select tier via CORAL_TIER env var
BUILD_TAGS="fts5"
if [ "$CORAL_TIER" = "dev" ]; then
    BUILD_TAGS+=",dev"
    echo "==> Tier: dev (EULA skipped)"
else
    echo "==> Tier: prod (EULA required)"
fi

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"

cd "$GO_DIR"

# The agent docs are embedded from the static tree: sync them in first, as each build job of release.yml does (a build without them serves no /api/agent-docs).
bash "$PROJECT_DIR/tools/sync-agent-docs.sh"

OVERLAY="$(go run ./tools/strip-static)" # the dashboard ships minified (#6208): a fresh owner-only folder; only the go build commands below read it
[ -n "$OVERLAY" ] || { echo "strip-static printed no overlay path" >&2; exit 1; }
# The script changes folder later (to the dist folder), so the cleanup runs from the module folder, where `go run` finds go.mod: it used to print "go.mod file not found" and leave the folder.
trap '(cd "$GO_DIR" && go run ./tools/strip-static -clean "$OVERLAY")' EXIT

# The same stamps as release.yml, minus the secrets: the version, and the Dropbox app key when DROPBOX_APP_KEY is set (#15065). No PostHogKey: a local build sends no usage analytics (#5184).
LDFLAGS="-s -w -X github.com/subgentic/coral/internal/config.Version=$VERSION"
if [ -n "${DROPBOX_APP_KEY:-}" ]; then
    LDFLAGS="$LDFLAGS -X github.com/subgentic/coral/internal/config.DropboxDefaultAppKey=$DROPBOX_APP_KEY"
fi

for cmd in coral launch-coral coral-board coral-agent coral-hook-agentic-state coral-hook-message-check coral-hook-session-start coral-hook-task-sync coral-update; do
    echo "==> Compiling $cmd"
    GOOS=linux GOARCH="$ARCH" CGO_ENABLED=0 go build -trimpath -overlay "$OVERLAY" -tags "$BUILD_TAGS" \
        -ldflags="$LDFLAGS" \
        -o "$BUILD_DIR/$cmd" "./cmd/$cmd/"
done

"$PROJECT_DIR/tests/release/verify_standard_bundle.sh" "$BUILD_DIR" "$ARCH"

echo "==> Creating tarball"
cd "$DIST_DIR"
TARBALL="coral-linux-${ARCH}-${VERSION}.tar.gz"
rm -f "$TARBALL"
tar czf "$TARBALL" -C coral-linux .

echo "==> Cleaning up build dir"
rm -rf "$BUILD_DIR"

echo ""
echo "Done! Installer at: $DIST_DIR/$TARBALL"
echo ""
echo "To install:"
echo "  tar xzf $TARBALL -C /usr/local/bin/"
echo "  coral --host 127.0.0.1 --port 8420"
