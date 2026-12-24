#!/usr/bin/env bash
# scale.sh - the 1,000-agent load test, simple form (goal #501, N12, task #29004).
#
#   PROFILE=small|medium|large bash tests/latency/scale.sh        (default small)
#
# Builds coral and the seeder from this checkout, seeds PROFILE from a fixed seed into its own data folder (a temp dir; never ~/.coral), starts the server on its own port with
# --cloud-url off, measures a cold start and then SECONDS of steady load, runs the work-count checks, and prints the metrics and the Medium pass marks. The metrics are written
# to $OUT (scale-metrics.json) so a before and after run can be compared: diff the two files. Exits 0 once the run is complete; the PASS/FAIL lines are the result to compare.
# It starts only its own processes and kills only those. It runs on mini or Linux CI, never on the Operator's Mac.
# Env: PROFILE SEED SECONDS_STEADY PORT GO REPO USETMUX KEEP_TEST_DATA OUT
set -u -o pipefail
export CORAL_TELEMETRY_DISABLED=1
if [[ "$(uname -s)" == "Darwin" && "${SCALE_ALLOW_MAC:-}" != "1" && "$(hostname -s)" != *mini* ]]; then
  echo "[scale] run this on mini or a Linux box (set SCALE_ALLOW_MAC=1 only on a test Mac)." >&2; exit 2
fi
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="${REPO:-$(cd "$HERE/../.." && pwd)}"
CORALGO="$REPO/coral-go"
GO="${GO:-go}"
PROFILE="${PROFILE:-small}"
SEED="${SEED:-1}"
SECONDS_STEADY="${SECONDS_STEADY:-${SECONDS_RUN:-60}}"
PORT="${PORT:-$(( 18400 + RANDOM % 500 ))}"
TMUX_BIN="$(command -v tmux || ls /opt/homebrew/bin/tmux /usr/local/bin/tmux 2>/dev/null | head -1)"
# No tmux: the awake agents are seeded asleep (a server resumes an awake agent with no terminal by starting its CLI), and the run says so. The built-in-terminal variant comes with mock-agent (task #29004, next step).
USETMUX="${USETMUX:-$([[ -n "$TMUX_BIN" ]] && echo true || echo false)}"
QA="$(mktemp -d "${TMPDIR:-/tmp}/coral-scale.XXXXXX")"   # short path: the tmux socket lives here
DATADIR="$QA/data"; PROJECTS="$QA/claude-projects"; SOCKET="$QA/tmux.sock"
OUT="${OUT:-$QA/scale-metrics.json}"
source "$HERE/../lib/mock_sandbox.sh"
SRVPID=""
log(){ echo "[scale] $*"; }
cleanup() {
  [[ -n "$SRVPID" ]] && kill -0 "$SRVPID" 2>/dev/null && { kill "$SRVPID" 2>/dev/null; sleep 2; kill -9 "$SRVPID" 2>/dev/null; }
  [[ -S "$SOCKET" && -n "$TMUX_BIN" ]] && "$TMUX_BIN" -S "$SOCKET" kill-server 2>/dev/null
  rm -rf "$CORALGO/cmd/qa3713seed" 2>/dev/null
  if [[ "${KEEP_TEST_DATA:-0}" == 1 ]]; then log "KEEP_TEST_DATA=1: left $QA"; else [[ -f "$OUT" && "$OUT" == "$QA"/* ]] && cp "$OUT" "${TMPDIR:-/tmp}/scale-metrics-$PROFILE.json"; rm -rf "$QA"; fi
  coral_test_sandbox_cleanup
}
trap cleanup EXIT

log "tmux=${TMUX_BIN:-none} usetmux=$USETMUX"
log "profile=$PROFILE seed=$SEED port=$PORT data=$DATADIR head=$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo n/a)"
( cd "$CORALGO" && "$GO" build -tags "dev fts5" -o "$QA/coral" ./cmd/coral ) || exit 1
rm -rf "$CORALGO/cmd/qa3713seed"; cp -r "$HERE/seed" "$CORALGO/cmd/qa3713seed"
( cd "$CORALGO" && "$GO" build -tags "dev fts5" -o "$QA/seed" ./cmd/qa3713seed ); rc=$?
rm -rf "$CORALGO/cmd/qa3713seed"; [[ $rc -eq 0 ]] || exit 1

log "seeding"
s0=$SECONDS
"$QA/seed" -profile "$PROFILE" -seed "$SEED" -usetmux="$USETMUX" -tmux "${TMUX_BIN:-tmux}" -datadir "$DATADIR" -projects "$PROJECTS" -socket "$SOCKET" -out "$QA/targets.json" | tail -3 || exit 1
log "seeded in $((SECONDS - s0)) s"

coral_test_sandbox
log "starting the server on 127.0.0.1:$PORT (cold start)"
env -u CORAL_CLOUD_URL HOME="$CORAL_TEST_HOME" USERPROFILE="$CORAL_TEST_HOME" PATH="$CORAL_TEST_STUB_BIN:$PATH" \
  CORAL_DATA_DIR="$DATADIR" CLAUDE_PROJECTS_DIR="$PROJECTS" CORAL_NO_DEMO_SEED=1 CORAL_NO_WELCOME=1 \
  "$QA/coral" --host 127.0.0.1 --port "$PORT" --cloud-url off --no-browser --backend tmux > "$QA/server.log" 2>&1 &
SRVPID=$!
for i in $(seq 1 120); do curl -s -o /dev/null "http://127.0.0.1:$PORT/api/health" && break; kill -0 "$SRVPID" 2>/dev/null || { tail -30 "$QA/server.log"; exit 1; }; sleep 1; done
export CORAL_API_KEY; CORAL_API_KEY="$(tr -d '[:space:]' < "$DATADIR/api_key")"

log "measuring: cold first requests, then ${SECONDS_STEADY} s steady"
python3 "$HERE/scale_measure.py" "http://127.0.0.1:$PORT" "$QA/targets.json" "$SRVPID" "$SECONDS_STEADY" "$OUT"
grep -E "\[runtime\]" "$QA/server.log" | tail -2

log "work-count checks (the ones main fails today print FAIL here: that is the baseline)"
( cd "$CORALGO" && CORAL_SCALE_CHECKS=1 "$GO" test -tags "dev fts5" ./internal/server/routes -run 'TestScaleWork' 2>&1 | grep -E "^(ok|FAIL|--- )|Messages:" )
coral_test_sandbox_check >"$QA/sandbox.txt" 2>&1 || log "note: the stub agent CLI was reached (the server probes its version at start): $(head -2 "$QA/sandbox.txt" | tr '\n' ' ')"
log "metrics: $OUT"
