#!/usr/bin/env bash
# Board helpers shared by the stress suites (sourced by agent_task_workflows.sh and pool_routing.sh): as_board, the role shortcuts, task_id, operator_seat.
export CORAL_TELEMETRY_DISABLED=1 # our own runs send no usage events (#4936)

as_board() {
    local session="$1" role="$2"; shift 2
    # Send the session token only under strict local auth (the default). A presented token's
    # identity is enforced in EVERY mode (#3495), so sending it strict-off would break the
    # assignment suite, which reuses one session under several board roles (SESS_A as both
    # Builder and Orchestrator) and depends on locality trust there. Strict-off: no token.
    local _tok=""
    case "$(printf %s "${CORAL_STRICT_LOCAL_AUTH:-on}" | tr 'A-Z' 'a-z')" in
        0|off|false|no) ;;
        *)              _tok="$(token_of "$session")" ;;
    esac
    # CORAL_TIMEOUT: the workflow tests send many board notices and nudges to one team in a burst, and Coral spaces a team's automated sends 2-3 s apart (#3613, up to 30 s in the request), so a CLI
    # call that nudges (submit-review, complete, assign) can take longer than the CLI's 10 s default while the server is doing exactly what it should.
    env -u TMUX -u CORAL_PORT CORAL_URL="$BASE_URL" CORAL_TIMEOUT="${CORAL_TIMEOUT:-60s}" \
        CORAL_SESSION_NAME="$session" CORAL_SUBSCRIBER_ID="$role" \
        CORAL_SESSION_TOKEN="$_tok" \
        "$TMPDIR_AT/coral-board" "$@"
}
builder() { as_board "$SESS_A" Builder "$@"; }
planner() { as_board "$SESS_PLANNER" Orchestrator "$@"; }
tester() { as_board "$SESS_B" Tester "$@"; }
reviewer() { as_board "$SESS_REVIEWER" Reviewer "$@"; }
task_id() { sed -n 's/^Created Task #\([0-9]*\):.*/\1/p'; }
workflow_detail() { builder task detail "$1" --json; }
workflow_status() { workflow_detail "$1" | jget "d['status']"; }
wait_task_status() {
    local id="$1" wanted="$2" attempt
    for attempt in $(seq 1 40); do
        [[ $(workflow_status "$id") == "$wanted" ]] && return 0
        sleep 0.25
    done
    return 1
}
wait_board_message() {
    local needle="$1" attempt
    for attempt in $(seq 1 40); do
        if api GET "/api/board/workflow-integration/messages/all?limit=500" | grep -Fq "$needle"; then
            return 0
        fi
        sleep 0.25
    done
    return 1
}
reject_board() {
    # Keep expected errors visible in retained test data.
    if "$@" >"$TMPDIR_AT/last-rejection.log" 2>&1; then return 1; fi
}

# An agent can join only a board it already has a seat on or was launched on (#11013: a join with its token to any other board is refused as cross_board), so the Operator seats these four
# on the shared board through the dashboard's API, and each agent's own join then records the board for its CLI.
operator_seat() {
    local board="$1" session="$2" role="$3" title="$4"
    api POST "/api/board/$board/subscribe" -d "{\"subscriber_id\":\"$role\",\"session_name\":\"$session\",\"job_title\":\"$title\"}" >/dev/null
}
