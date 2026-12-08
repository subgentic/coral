#!/usr/bin/env bash
# Release flow, end to end (#25155, goals #378): releases set themselves up and move correctly. A private dev Coral, a temp git repo with a bare remote, scripted mock agents and the real coral-board CLI. No model calls.
# It drives tasks #25153 (a batch opens when release/vX appears, fills from the branch, closes at the tag) and #25154 (target_release planned, shipped_in found by git) through the API and the CLI, with PASS/FAIL lines and a totals line.
#
#   tests/stress/run_release_flow.sh [--cycles N]      N releases (default 5; cycle k also walks scenario k, see release_flow.py); the server is restarted in the middle of the middle cycle
#   CORAL_TEST_PORT=8497 CORAL_TEST_BACKEND=tmux|pty   a free port (never 8420; default: the first free one from 8497), the agent backend (default tmux)
#   KEEP_TEST_DATA=1                                   keep the temp folder (the repo, the data dir, the server log)
# The test Coral runs its batch pass every second and forgets git answers after 0.5 s (CORAL_MERGE_BATCH_SECONDS, CORAL_GIT_CACHE_SECONDS), so a release step shows in a second or two instead of a minute.
# Exit 0 only when every check passed. Requires Go, Python 3.9+, Node, git, curl, and tmux (or CORAL_TEST_BACKEND=pty). Never touches ~/.coral or :8420.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../lib/agent_env.sh"
source "$SCRIPT_DIR/../lib/backend.sh"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CYCLES=5
while (( $# )); do
    case "$1" in
        --cycles) CYCLES="${2:-}"; shift 2 ;;
        --cycles=*) CYCLES="${1#--cycles=}"; shift ;;
        -h|--help) sed -n 2,10p "${BASH_SOURCE[0]}"; exit 0 ;;
        *) echo "ERROR: unknown option $1 (--cycles N)" >&2; exit 2 ;;
    esac
done
[[ "$CYCLES" =~ ^[0-9]+$ ]] && (( 10#$CYCLES >= 1 && 10#$CYCLES <= 50 )) || { echo "ERROR: --cycles is a number from 1 to 50." >&2; exit 2; }
PORT="${CORAL_TEST_PORT:-}"
if [[ -z "$PORT" ]]; then  # no port named: the first free one from 8497 (two runs at once, on one computer, do not collide)
    # Free is not enough: two runs started together both see the same port free, so a port is also claimed by making a lock folder (mkdir is atomic), freed when the run ends; a lock whose run is gone is taken over.
    for PORT in $(seq 8497 8540); do
        PORT_LOCK="${TMPDIR:-/tmp}/coral-port-lock-$PORT"
        if ! mkdir "$PORT_LOCK" 2>/dev/null; then
            kill -0 "$(cat "$PORT_LOCK/pid" 2>/dev/null)" 2>/dev/null && continue
            rm -rf "$PORT_LOCK"; mkdir "$PORT_LOCK" 2>/dev/null || continue
        fi
        echo $$ > "$PORT_LOCK/pid"
        coral_test_port_in_use "$PORT" || break
        rm -rf "$PORT_LOCK"; PORT_LOCK=""
    done
fi
if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 || 10#$PORT == 8420 )); then
    echo "ERROR: use a valid non-production port, never 8420." >&2
    exit 2
fi
BASE_URL="http://127.0.0.1:$PORT"
TMPDIR_RF=""
log() { echo "[release-flow] $*"; }
# The server may be restarted by the driver, so its pid is read from the file its start script writes, and only killed when its command line is this runner's own binary.
stop_server() {
    local pid
    pid="$(cat "$TMPDIR_RF/server.pid" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && ps -o command= -p "$pid" 2>/dev/null | grep -qF "$TMPDIR_RF/coral"; then
        kill "$pid" 2>/dev/null || true
        while kill -0 "$pid" 2>/dev/null; do command sleep 0.2; done
    fi
}
cleanup() {
    local result=$?
    trap - EXIT
    [[ -n "${PORT_LOCK:-}" ]] && rm -rf "$PORT_LOCK"
    coral_test_watchdog_stop
    stop_server
    # Only this runner's socket; never the inherited/production tmux server.
    if [[ -n "${CORAL_DATA_DIR:-}" && -S "$CORAL_DATA_DIR/tmux.sock" ]]; then
        tmux -S "$CORAL_DATA_DIR/tmux.sock" kill-server 2>/dev/null || true
    fi
    if ! coral_test_sandbox_check; then result=1; fi
    coral_test_sandbox_cleanup
    local passed=0 failed=0
    if [[ -f "$TMPDIR_RF/rf-counts" ]]; then
        read -r passed failed < "$TMPDIR_RF/rf-counts"
    fi
    if (( result != 0 && failed == 0 )); then failed=1; fi
    log "Runner totals: PASS=$passed FAIL=$failed"
    if [[ $result -ne 0 || ${KEEP_TEST_DATA:-0} == 1 ]]; then
        log "Retained private test data: $TMPDIR_RF"
    else
        coral_test_rm_tree "$TMPDIR_RF"
    fi
    exit "$result"
}
if coral_test_port_in_use "$PORT"; then
    echo "ERROR: port $PORT is in use; set CORAL_TEST_PORT to a free port." >&2
    exit 2
fi
# A name that a blanket "rm -rf coral-test-rf.*" (another agent tidying its own runs) does not match: a swept folder made a run die mid-cycle (#25199).
TMPDIR_RF="$(mktemp -d "${TMPDIR:-/tmp}/coral-test-releaseflow-own.XXXXXX")"
export TMPDIR="$TMPDIR_RF"
export CORAL_DATA_DIR="$TMPDIR_RF/coral-data"
export GOMAXPROCS="${GOMAXPROCS:-2}" GOMEMLIMIT="${GOMEMLIMIT:-512MiB}"
export CORAL_TELEMETRY_DISABLED=1 CORAL_NO_DEMO_SEED=1 CORAL_NO_WELCOME=1
export CORAL_TMUX_NO_FALLBACK=1
mkdir -p "$CORAL_DATA_DIR" "$TMPDIR_RF/env-dump" "$TMPDIR_RF/work"
coral_test_sandbox
trap cleanup EXIT
coral_test_watchdog

log "Building isolated server, real board CLI, hooks and mock agent..."
(
    cd "$REPO_ROOT/coral-go"
    go build -p 1 -tags "dev fts5" -o "$TMPDIR_RF/" ./cmd/coral ./cmd/coral-board ./cmd/coral-agent \
        ./cmd/coral-hook-agentic-state ./cmd/coral-hook-session-start ./cmd/coral-hook-message-check ./cmd/coral-hook-task-sync
    go build -p 1 -o "$TMPDIR_RF/mock-agent${CORAL_TEST_EXE}" ./cmd/mock-agent
)
# One start script for the first start and for the restart the driver makes in the middle of a cycle.
START="$TMPDIR_RF/start-server.sh"
{
    echo '#!/usr/bin/env bash'
    echo 'echo $$ > '"$(printf %q "$TMPDIR_RF/server.pid")"
    printf 'exec env -u CORAL_PORT -u CORAL_URL -u CLAUDE_PROJECTS_DIR -u GEMINI_TMP_DIR -u ANTIGRAVITY_DATA_DIR -u PI_CODING_AGENT_DIR'
    printf ' HOME=%q USERPROFILE=%q CODEX_HOME=%q PATH=%q' "$(coral_test_native_path "$CORAL_TEST_HOME")" "$(coral_test_native_path "$CORAL_TEST_HOME")" \
        "$(coral_test_native_path "$CORAL_TEST_HOME/.codex")" "$CORAL_TEST_STUB_BIN:$PATH"
    printf ' MOCK_AGENT_ENV_DUMP=%q CORAL_MERGE_BATCH_SECONDS=1 CORAL_GIT_CACHE_SECONDS=0.5' "$(coral_test_native_path "$TMPDIR_RF/env-dump")"
    printf ' %q --home %q --no-browser --cloud-url off --host 127.0.0.1 --port %q --backend %q' "$TMPDIR_RF/coral${CORAL_TEST_EXE}" \
        "$(coral_test_native_path "$CORAL_DATA_DIR")" "$PORT" "$CORAL_TEST_BACKEND"
    printf ' >>%q 2>&1\n' "$TMPDIR_RF/server.log"
} > "$START"
chmod +x "$START"
"$START" &
# Bounded connection readiness; the private login below also verifies the responding server.
command curl -sS --retry 8 --retry-connrefused --retry-max-time 40 --max-time 3 \
    -o /dev/null "$BASE_URL/api/health" 2>"$TMPDIR_RF/readiness.log"
JAR="$TMPDIR_RF/cookies.txt"
LINK=""
for _ in $(seq 1 40); do  # the server answers its health check a moment before it has written the command-line token the sign-in link needs
    LINK=$("$TMPDIR_RF/coral${CORAL_TEST_EXE}" open --print --url "$BASE_URL" --home "$(coral_test_native_path "$CORAL_DATA_DIR")" 2>/dev/null \
        | sed -n 's/^ *\(http[^ ]*login_token=[^ ]*\).*/\1/p' | head -1) || true
    [[ -n "$LINK" ]] && break
    command sleep 0.5
done
[[ -n "$LINK" ]] || { log "Private server supplied no login link"; exit 1; }
command curl -sS --max-time 10 -o /dev/null -c "$JAR" "$LINK"
unset LINK
log "Running the release flow on $BASE_URL ($CORAL_TEST_BACKEND), $CYCLES cycles..."
python3 "$SCRIPT_DIR/release_flow.py" "$BASE_URL" "$(coral_test_native_path "$TMPDIR_RF")" "$CORAL_TEST_EXE" "$CORAL_TEST_BACKEND" "$(coral_test_native_path "$CORAL_TEST_HOME")" "$CYCLES" "$START"
coral_test_sandbox_check
