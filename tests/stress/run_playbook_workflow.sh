#!/usr/bin/env bash
# Playbook workflows (#25117): an ask goes in at POST /api/intake, a real dev Coral starts the team, and scripted mock agents (cmd/mock-agent, MOCK_AGENT_SCRIPT_DIR) run real coral-board
# commands through the task, review and close-out flow. Private server, no model calls. One command: tests/stress/run_playbook_workflow.sh
# Requires Go, Python 3.9+, Node, curl, and tmux (or CORAL_TEST_BACKEND=pty).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../lib/agent_env.sh"
source "$SCRIPT_DIR/../lib/backend.sh"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PORT="${CORAL_TEST_PORT:-8496}"
REPEAT="${CORAL_TEST_REPEAT:-1}"
[[ "$REPEAT" =~ ^[0-9]+$ ]] && (( 10#$REPEAT >= 1 )) || { echo "ERROR: CORAL_TEST_REPEAT is a number from 1." >&2; exit 2; }
if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 || 10#$PORT == 8420 )); then
    echo "ERROR: use a valid non-production port, never 8420." >&2
    exit 2
fi
BASE_URL="http://127.0.0.1:$PORT"
SERVER_PID=""
SERVER_START=""
TMPDIR_PBW=""
log() { echo "[playbook-workflow] $*"; }
cleanup() {
    local result=$?
    trap - EXIT
    coral_test_watchdog_stop
    if [[ -n "$SERVER_PID" ]] && coral_test_same_process "$SERVER_PID" "$SERVER_START"; then
        kill "$SERVER_PID" 2>/dev/null || true
        wait "$SERVER_PID" 2>/dev/null || true
    fi
    # Only this runner's socket; never the inherited/production tmux server.
    if [[ -n "${CORAL_DATA_DIR:-}" && -S "$CORAL_DATA_DIR/tmux.sock" ]]; then
        tmux -S "$CORAL_DATA_DIR/tmux.sock" kill-server 2>/dev/null || true
    fi
    if ! coral_test_sandbox_check; then result=1; fi
    coral_test_sandbox_cleanup
    local passed=0 failed=0
    if [[ -f "$TMPDIR_PBW/pbw-counts" ]]; then
        read -r passed failed < "$TMPDIR_PBW/pbw-counts"
    fi
    if (( result != 0 && failed == 0 )); then failed=1; fi
    log "Runner totals: PASS=$passed FAIL=$failed"
    if [[ $result -ne 0 || ${KEEP_TEST_DATA:-0} == 1 ]]; then
        log "Retained private test data: $TMPDIR_PBW"
    else
        coral_test_rm_tree "$TMPDIR_PBW"
    fi
    exit "$result"
}
if coral_test_port_in_use "$PORT"; then
    echo "ERROR: port $PORT is in use; set CORAL_TEST_PORT to a free port." >&2
    exit 2
fi
TMPDIR_PBW="$(mktemp -d "${TMPDIR:-/tmp}/coral-test-pbw.XXXXXX")"
export TMPDIR="$TMPDIR_PBW"
export CORAL_DATA_DIR="$TMPDIR_PBW/coral-data"
export GOMAXPROCS="${GOMAXPROCS:-2}" GOMEMLIMIT="${GOMEMLIMIT:-512MiB}"
export CORAL_TELEMETRY_DISABLED=1 CORAL_NO_DEMO_SEED=1 CORAL_NO_WELCOME=1 CORAL_INTAKE_CALLBACK_LOOPBACK=1
export CORAL_TMUX_NO_FALLBACK=1
mkdir -p "$CORAL_DATA_DIR" "$TMPDIR_PBW/env-dump" "$TMPDIR_PBW/work" "$TMPDIR_PBW/scripts"
coral_test_sandbox
trap cleanup EXIT
coral_test_watchdog

log "Building isolated server, real board CLI, hooks and mock agent..."
(
    cd "$REPO_ROOT/coral-go"
    go build -p 1 -tags "dev fts5" -o "$TMPDIR_PBW/" ./cmd/coral ./cmd/coral-board ./cmd/coral-agent \
        ./cmd/coral-hook-agentic-state ./cmd/coral-hook-session-start ./cmd/coral-hook-message-check ./cmd/coral-hook-task-sync
    go build -p 1 -o "$TMPDIR_PBW/mock-agent${CORAL_TEST_EXE}" ./cmd/mock-agent
)
env -u CORAL_PORT -u CORAL_URL -u CLAUDE_PROJECTS_DIR -u GEMINI_TMP_DIR -u ANTIGRAVITY_DATA_DIR -u PI_CODING_AGENT_DIR \
    HOME="$(coral_test_native_path "$CORAL_TEST_HOME")" USERPROFILE="$(coral_test_native_path "$CORAL_TEST_HOME")" \
    CODEX_HOME="$(coral_test_native_path "$CORAL_TEST_HOME/.codex")" PATH="$CORAL_TEST_STUB_BIN:$PATH" \
    MOCK_AGENT_ENV_DUMP="$(coral_test_native_path "$TMPDIR_PBW/env-dump")" MOCK_AGENT_SCRIPT_DIR="$TMPDIR_PBW/scripts" \
    "$TMPDIR_PBW/coral${CORAL_TEST_EXE}" --home "$(coral_test_native_path "$CORAL_DATA_DIR")" \
    --no-browser --cloud-url off --host 127.0.0.1 --port "$PORT" --backend "$CORAL_TEST_BACKEND" \
    >"$TMPDIR_PBW/server.log" 2>&1 &
SERVER_PID=$!
SERVER_START="$(coral_test_proc_start "$SERVER_PID")"
[[ -n "$SERVER_START" ]] || { log "Cannot identify the server process"; exit 1; }
# Bounded connection readiness; the private login below also verifies the responding server.
command curl -sS --retry 8 --retry-connrefused --retry-max-time 40 --max-time 3 \
    -o /dev/null "$BASE_URL/api/health" 2>"$TMPDIR_PBW/readiness.log"
JAR="$TMPDIR_PBW/cookies.txt"
LINK=$("$TMPDIR_PBW/coral${CORAL_TEST_EXE}" open --print --url "$BASE_URL" --home "$(coral_test_native_path "$CORAL_DATA_DIR")" \
    | sed -n 's/^ *\(http[^ ]*login_token=[^ ]*\).*/\1/p' | head -1)
[[ -n "$LINK" ]] || { log "Private server supplied no login link"; exit 1; }
command curl -sS --max-time 10 -o /dev/null -c "$JAR" "$LINK"
unset LINK
log "Running the playbook workflows on $BASE_URL ($CORAL_TEST_BACKEND)..."
python3 "$SCRIPT_DIR/playbook_workflow.py" "$BASE_URL" "$(coral_test_native_path "$TMPDIR_PBW")" "$CORAL_TEST_EXE" "$CORAL_TEST_BACKEND" "$(coral_test_native_path "$CORAL_TEST_HOME")" "$SCRIPT_DIR/playbook_workflow"
echo "ok" > "$TMPDIR_PBW/pbw-done"
coral_test_sandbox_check
