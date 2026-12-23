#!/usr/bin/env bash
#
# Regression checks for four bugs of v2.1.57 (task #28740), on one real, isolated Coral with real agent sessions (the stand-in CLI, cmd/mock-agent, in ready mode with its raw-input log):
#   nudge     (#28737, #28728)  the Operator's chat message and a board nudge typed at the same moment are never one line, and each arrives whole (delivery_regressions.py)
#   resource  (#28726)          four agents claim one slot at once and wait their turn: every call ends, 0 holds are left, and no agent is told "your waiting command ended"; then the server stops answering for
#                               longer than a sleep (SIGSTOP, as a closed laptop) and the waiting claims are still in line, still never told their command ended
#   seat      (#28698)          the Orchestrator is restarted by the Operator under a launch grant and its new session still starts agents: no "not_the_seat"
#   idle      (#28729)          an agent parked on a bare "coral-board wait" is idle at its prompt: the team's availability does not say it waits on "a board message"; a wait on a sender still says so
# Usage:  tests/stress/run_delivery_regressions.sh      CORAL_DELIVERY_PORT (default 8478), ONLY=nudge,resource,seat,idle (default all), KEEP_TEST_DATA=1
# Never touches ~/.coral or ports 8420/8450; the server runs with --cloud-url off, a data folder of its own and is stopped by PID, its tmux by its own socket. Run it on go-pool/cdp-pool, never on the operator's Mac.
#
set -euo pipefail
export CORAL_TELEMETRY_DISABLED=1
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../lib/agent_env.sh"
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../lib/backend.sh"
EXE="$CORAL_TEST_EXE"
if coral_test_is_windows; then echo "SKIP: the process checks need ps (not on Windows)"; exit 0; fi
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CORAL_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)/coral-go"
PORT="${CORAL_DELIVERY_PORT:-8478}"
if [[ "$PORT" == 8420 || "$PORT" == 8450 ]]; then echo "ERROR: refusing port $PORT (a live Coral server's port); pick another port." >&2; exit 2; fi
BASE="http://127.0.0.1:${PORT}"
ONLY="${ONLY:-nudge,resource,seat,idle}"
want() { [[ ",$ONLY," == *",$1,"* ]]; }
PASS=0; FAIL=0; SERVER_PID=""
TMP="$(mktemp -d /tmp/cdr.XXXXXX)"
export TMPDIR="$TMP"
DATA="$TMP/d"; BIN="$TMP/bin"; RAW="$TMP/raw"
mkdir -p "$DATA" "$BIN" "$RAW" "$TMP/h" "$TMP/w"
log()  { echo "[delivery-regressions] $*"; }
pass() { PASS=$((PASS + 1)); log "PASS: $*"; }
fail() { FAIL=$((FAIL + 1)); log "FAIL: $*"; }
cleanup() {
    local code=$?
    if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then kill -CONT "$SERVER_PID" 2>/dev/null || true; kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
    for sock in "$DATA"/tmux.sock "$DATA"/*.sock; do [[ -S "$sock" ]] && tmux -S "$sock" kill-server 2>/dev/null || true; done
    local pid
    for pid in $(ps -eo pid=,args= | awk -v b="$BIN/mock-agent" '$2 == b {print $1}'); do kill "$pid" 2>/dev/null || true; done
    if [[ $code -ne 0 || $FAIL -gt 0 || ${KEEP_TEST_DATA:-0} == 1 ]]; then log "Test data and server log kept: $TMP"; else rm -rf "$TMP" 2>/dev/null || { sleep 2; rm -rf "$TMP" 2>/dev/null || true; }; fi
    coral_test_sandbox_cleanup
    exit "$code"
}
trap cleanup EXIT
api() { local m="$1" p="$2"; shift 2; curl -s -m 20 -X "$m" "$BASE$p" -H "Content-Type: application/json" "$@"; }
wait_until() { local limit=$1 what=$2; shift 2; local end=$((SECONDS + limit)); while ! "$@"; do if (( SECONDS >= end )); then fail "timed out waiting for $what"; return 1; fi; sleep 0.5; done; }
# The Operator: the signed command line, outside any agent (an agent's token is never this one).
operator() { env -i PATH="$PATH" HOME="$TMP/h" CORAL_URL="$BASE" CORAL_DATA_DIR="$DATA" CORAL_DIR="$DATA" "$BIN/coral-board" "$@"; }

log "Building coral, its hooks and the stand-in agent..."
(cd "$CORAL_DIR" && go build -tags "dev fts5" -o "$BIN/" ./cmd/coral ./cmd/coral-board ./cmd/coral-agent ./cmd/coral-hook-agentic-state ./cmd/coral-hook-session-start ./cmd/coral-hook-message-check ./cmd/coral-hook-task-sync \
    && go build -o "$BIN/mock-agent$EXE" ./cmd/mock-agent/) 2>&1 | grep -v "ld: warning" || true
coral_test_sandbox
log "Starting an isolated server on $PORT (data $DATA)..."
env -u CORAL_CLOUD_URL -u CLAUDE_PROJECTS_DIR HOME="$TMP/h" PATH="$CORAL_TEST_STUB_BIN:$PATH" \
    CORAL_NO_DEMO_SEED=1 CORAL_NO_WELCOME=1 CORAL_TMUX_NO_FALLBACK=1 MOCK_AGENT_CORAL_BOARD="$BIN/coral-board" MOCK_AGENT_RAW_DIR="$RAW" \
    "$BIN/coral" --home "$DATA" --no-browser --cloud-url off --host 127.0.0.1 --port "$PORT" --backend "$CORAL_TEST_BACKEND" --strict-local-auth=false >"$TMP/server.log" 2>&1 &
SERVER_PID=$!
wait_until 30 "the server" curl -fsS -m 2 "$BASE/api/health" -o /dev/null || exit 1
# The dashboard's sign-in: a single-use 'coral open' link traded for the session cookie. What only the Operator may do (the launch grant) and a person's chat send go with it.
LINK=$("$BIN/coral$EXE" open --print --url "$BASE" --home "$DATA" | sed -n 's/^ *\(http[^ ]*login_token=[^ ]*\).*/\1/p' | head -1)
[[ -n "$LINK" ]] || { fail "coral open printed no sign-in link"; exit 1; }
curl -s -m 10 -o /dev/null -c "$TMP/cookies.txt" "$LINK"
COOKIE=$(awk '$6 ~ /^coral_session/ {print $6 "=" $7}' "$TMP/cookies.txt" | tail -1)
[[ -n "$COOKIE" ]] || { fail "the sign-in link gave no session cookie"; exit 1; }
oapi() { local m="$1" p="$2"; shift 2; curl -s -m 20 -X "$m" "$BASE$p" -H "Content-Type: application/json" -H "Origin: $BASE" -H "Sec-Fetch-Site: same-origin" -H "Cookie: $COOKIE" "$@"; }
# the stand-in in ready mode: a real agent that runs hooks, takes typed commands and records the bytes its terminal gets
printf '#!/bin/sh\nMOCK_AGENT_READY=1 exec "%s" "$@"\n' "$BIN/mock-agent" > "$TMP/claude"; chmod 755 "$TMP/claude"
api PUT /api/settings -d "{\"cli_path_claude\": \"$TMP/claude\"}" >/dev/null

BOARD=reg-team
out=$(api POST /api/sessions/launch-team -d "{\"board_name\":\"$BOARD\",\"working_dir\":\"$TMP/w\",\"agents\":[
    {\"agent_type\":\"claude\",\"name\":\"Orchestrator\",\"prompt\":\"Lead.\"},{\"agent_type\":\"claude\",\"name\":\"Ann\",\"prompt\":\"Dev.\"},{\"agent_type\":\"claude\",\"name\":\"Bob\",\"prompt\":\"Dev.\"},
    {\"agent_type\":\"claude\",\"name\":\"Cat\",\"prompt\":\"Dev.\"},{\"agent_type\":\"claude\",\"name\":\"Dan\",\"prompt\":\"Dev.\"}]}")
echo "$out" | grep -q '"session' || { fail "team launch: $out"; exit 1; }
BOARD=$(echo "$out" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("board",""))') # the team's board id: the name it was launched under is only its label
[[ -n "$BOARD" ]] || BOARD=reg-team
sid_of() { api GET /api/sessions/live | python3 -c '
import sys,json
d=json.load(sys.stdin); d=d.get("sessions",d) if isinstance(d,dict) else d
for s in d:
    if s.get("agent_name")==sys.argv[1] or s.get("display_name")==sys.argv[1] or s.get("name","").startswith(sys.argv[1]): print(s["name"], s["session_id"]); break' "$1"; }
declare_agent() { # declare_agent VAR Name: VAR_name and VAR_sid, once the agent is up
    local who; who=$(sid_of "$2"); [[ -n "$who" ]] || return 1
    eval "$1_name=\${who% *}; $1_sid=\${who#* }"
}
up() { declare_agent ORCH Orchestrator && declare_agent ANN Ann && declare_agent BOB Bob && declare_agent CAT Cat && declare_agent DAN Dan; }
wait_until 120 "the five agents to start" up || exit 1
send() { api POST "/api/sessions/live/$1/send" -d "{\"command\":\"$3\",\"agent_type\":\"claude\",\"session_id\":\"$2\"}" >/dev/null; }
capture() { api GET "/api/sessions/live/$1/capture?agent_type=claude&session_id=$2" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("capture", d.get("output","")) if isinstance(d,dict) else d)'; }
ready() { capture "$1" "$2" | grep -q "raw input ready"; }
for a in ORCH ANN BOB CAT DAN; do n=${a}_name; s=${a}_sid; wait_until 60 "$a's stand-in" ready "${!n}" "${!s}" || true; done
captured() { capture "$1" "$2" | tr -d '\n' | grep -q "$3"; }

# ── nudge (#28737, #28728) ────────────────────────────────────────────
if want nudge; then
    log "nudge: the Operator's message and a board nudge at the same moment, 27 rounds..."
    if python3 "$SCRIPT_DIR/delivery_regressions.py" nudge --base "$BASE" --data-dir "$DATA" --raw-dir "$RAW" --name "$ANN_name" --sid "$ANN_sid" --cookie "$COOKIE" | sed 's/^/    /'; then
        pass "the Operator's chat message and a board nudge were never one line, and every accepted message arrived whole"
    else
        fail "a nudge and the Operator's message collided (see the lines above)"
    fi
fi

# ── resource queue (#28726) ───────────────────────────────────────────
if want resource; then
    operator resource define cq --slots 1 --machine test --lease 120s --description "a stress slot: nothing runs on it" >/dev/null && pass "a one-slot resource cq is defined" || fail "define cq"
    holders() { operator resource status cq | sed -n 's/^  holds   #[0-9]* \([^:( ]*\).*/\1/p' | tr '\n' ' '; }
    queued() { operator resource status cq | grep -cE '^ *[0-9]+\.  *#[0-9]+' || true; }
    nobody() { [[ -z "$(holders | tr -d ' ')" ]]; }
    ended_notices() { grep -l "waiting command ended" "$RAW"/*.raw 2>/dev/null | wc -l | tr -d ' '; }
    claim_call() { # an agent's call that waits for the slot and keeps it for 2 s: the shell hook gives it back when the call ends, no release command
        send "$1" "$2" "MOCK_BASH wait $BIN/coral-board resource claim cq --wait --note $3; sleep 2"
    }
    log "resource: four agents claim cq at once, three rounds..."
    for round in 1 2 3; do
        claim_call "$ANN_name" "$ANN_sid" a; claim_call "$BOB_name" "$BOB_sid" b; claim_call "$CAT_name" "$CAT_sid" c; claim_call "$DAN_name" "$DAN_sid" d
        sleep 3
        wait_until 120 "round $round's four calls to end" nobody || true
        sleep 3
        [[ -z "$(holders | tr -d ' ')" && "$(queued)" == 0 ]] && pass "round $round: every call ended, 0 holds and nobody in line" || fail "round $round: holds [$(holders)], $(queued) in line: $(operator resource status cq | tr -s ' ' | head -6 | tr '\n' '|')"
    done
    [[ "$(ended_notices)" == 0 ]] && pass "no agent was told its waiting command ended" || fail "an agent got a false 'waiting command ended' notice: $(grep -l 'waiting command ended' "$RAW"/*.raw | head -3)"

    log "resource: the server stops answering for 70 s (longer than twice the 30 s a waiting place may go unasked) while two claims wait..."
    claim_call "$ANN_name" "$ANN_sid" hold   # takes the slot ...
    send "$ANN_name" "$ANN_sid" "MOCK_BASH nowait $BIN/coral-board resource claim cq --note hold-through-gap; sleep 150"
    holder_ann() { [[ "$(holders)" == *Ann* ]]; }
    wait_until 30 "Ann to hold cq" holder_ann || true
    send "$BOB_name" "$BOB_sid" "MOCK_BASH nowait $BIN/coral-board resource claim cq --wait --note b-wait; sleep 1"
    send "$CAT_name" "$CAT_sid" "MOCK_BASH nowait $BIN/coral-board resource claim cq --wait --note c-wait; sleep 1"
    two_waiting() { [[ "$(queued)" -ge 2 ]]; }
    wait_until 40 "two claims to be in line" two_waiting || true
    kill -STOP "$SERVER_PID"; sleep 70; kill -CONT "$SERVER_PID"
    wait_until 30 "the server to answer again" curl -fsS -m 2 "$BASE/api/health" -o /dev/null || true
    sleep 8
    [[ "$(queued)" -ge 2 ]] && pass "after the gap both waiting claims are still in line ($(queued))" || fail "the waiting claims lost their place across the gap: $(operator resource status cq | tr -s ' ' | tr '\n' '|')"
    [[ "$(ended_notices)" == 0 ]] && pass "and none was told its waiting command ended" || fail "a waiting claim was told its command ended after the gap"
    operator resource release cq >/dev/null 2>&1 || true
fi

# ── idle agent status (#28729) ────────────────────────────────────────
if want idle; then
    availability() { api GET "/api/teams/detail/$BOARD/availability" | python3 -c '
import sys,json
d=json.load(sys.stdin)
for a in d.get("agents",[]):
    if a.get("agent_name")==sys.argv[1] or a.get("name")==sys.argv[1] or a.get("display_name")==sys.argv[1]:
        print(json.dumps(a)); break' "$1"; }
    field() { python3 -c 'import sys,json; a=json.loads(sys.stdin.read() or "{}"); v=a.get(sys.argv[1]); print("" if v is None else v if isinstance(v,str) else json.dumps(v))' "$1"; }
    send "$BOB_name" "$BOB_sid" "MOCK_BASH nowait $BIN/coral-board wait --timeout 10m"
    sleep 6
    a=$(availability Bob)
    [[ -n "$a" ]] || { fail "idle: Bob is not in the team's availability"; a='{}'; }
    wo=$(echo "$a" | field waiting_on); reason=$(echo "$a" | field reason)
    [[ -z "$wo" && "$reason" != *"board message"* ]] && pass "idle: an agent parked on a bare 'coral-board wait' does not report waiting on a board message (reason: ${reason:-none})" || fail "idle: waiting_on=$wo reason=$reason"
    send "$CAT_name" "$CAT_sid" "MOCK_BASH nowait $BIN/coral-board wait --from Ann --timeout 10m"
    sleep 6
    a=$(availability Cat); wo=$(echo "$a" | field waiting_on)
    [[ -n "$wo" ]] && pass "idle: a wait on a sender still says what the agent waits on ($wo)" || fail "idle: Cat waits on Ann but availability says nothing: $a"
fi

# ── seat (#28698) ─────────────────────────────────────────────────────
if want seat; then
    code=$(oapi PUT "/api/board/$BOARD/orchestrator-grant" -d "{\"enabled\":true,\"seat_session\":\"$ORCH_sid\",\"max_live\":9}" -o "$TMP/grant.json" -w '%{http_code}')
    [[ "$code" == 200 ]] && pass "seat: the Operator switched the launch grant on for the Orchestrator" || fail "seat: the grant answered $code: $(cat "$TMP/grant.json")"
    send "$ORCH_name" "$ORCH_sid" "MOCK_BASH wait $BIN/coral-board wake Dan"
    sleep 6
    first=$(capture "$ORCH_name" "$ORCH_sid" | tr -d '\n')
    log "seat: the first call answered: ${first: -200}"
    [[ "$first" != *not_the_seat* ]] && pass "seat: before the restart the Orchestrator's call is not refused as not the seat" || fail "seat: refused before any restart: ${first: -300}"
    old_sid="$ORCH_sid"
    log "seat: the Operator restarts the Orchestrator..."
    code=$(oapi POST "/api/sessions/live/$ORCH_name/restart" -d "{\"agent_type\":\"claude\",\"session_id\":\"$ORCH_sid\"}" -o "$TMP/restart.json" -w '%{http_code}')
    [[ "$code" == 200 ]] && pass "seat: the restart answered 200" || fail "seat: the restart answered $code: $(cat "$TMP/restart.json")"
    new_up() { declare_agent ORCH Orchestrator && [[ "$ORCH_sid" != "$old_sid" ]]; }
    wait_until 90 "the restarted Orchestrator's new session" new_up || true
    wait_until 60 "its stand-in" ready "$ORCH_name" "$ORCH_sid" || true
    send "$ORCH_name" "$ORCH_sid" "MOCK_BASH wait $BIN/coral-board restart Dan"
    sleep 8
    second=$(capture "$ORCH_name" "$ORCH_sid" | tr -d '\n')
    log "seat: the new session's call answered: ${second: -200}"
    [[ "$second" != *not_the_seat* && "$second" != *"only the orchestrator seat"* ]] && pass "seat: the restarted Orchestrator's new session still starts agents (no not_the_seat)" || fail "seat: the new session was refused: ${second: -300}"
fi

log "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
