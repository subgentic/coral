#!/usr/bin/env bash
#
# Pool routing under concurrency (goal #474, Pools 5). Sourced by run_agent_tasks.sh (or run alone with
# CORAL_STRESS_ONLY=pool, the quick way to repeat it). A fresh board, the real coral-board CLI, eight live
# mock agents (strict auth: each has its own token), no fixed sleeps: every wait is on a condition.
# Needs: as_board, operator_seat, pr_orch, task_id (board_helpers.sh), api, jget, capture, check, log,
# launch_agent, start_server, wait_for_server, TMPDIR_AT, SCRIPT_DIR.
#
#  a  50 tasks into one pool at once, 8 free members: each assigned once, nobody holds two, all done
#  b  members freeing at the same instant (complete, review, cancel): nothing assigned twice or lost
#  c  tasks with no assignee: no @notify-all line, each goes to exactly one Team-pool member
#  d  mixed priorities: critical, high, medium, low, oldest first within one
#  e  no free member: the tasks wait and nothing is typed into a terminal; they route one by one as members free up
#  f  auto-launch off by default, the Operator's switch off, the hourly cap, a sleeper woken before a launch
#  g  a member removed from a pool while its tasks are routed never gets one afterwards
#  h  the server restarted mid-run: no duplicate or lost assignment

PR_BOARD="pool-routing"
set +e   # every step is judged by a check, never by an unguarded exit; set -e comes back at the end of this file
[[ -n "${POOL_TRACE:-}" ]] && { PS4='+pool:${LINENO}: '; set -x; }
PR_N=8
PR_SNAP="$TMPDIR_AT/pr-snap.json"
PR_CHECK="$SCRIPT_DIR/pool_routing_check.py"
declare -a PW_SESS PW_SID PW_NAME

pw()      { local who="$1"; shift; local n="${who#PW}"; as_board "${PW_SESS[n]}" "PW$n" "$@"; }   # a member, by subscriber name (PW3)
pr_api()  { local m="$1" p="$2"; shift 2; api "$m" "/api/board/$PR_BOARD$p" "$@"; }
pr_orch() { as_board "$PR_ORCH_SESS" "Pool Orchestrator" "$@"; }   # the launch put it on the board under its display name
pr_snap() { pr_orch task list --all --json >"$PR_SNAP"; }
pr_chk()  { pr_snap; python3 "$PR_CHECK" "$PR_SNAP" "$2" "$1" "${@:3}"; }   # pr_chk <title prefix> <command> (see pool_routing_check.py)
pr_msgs() { pr_api GET "/messages/all?limit=2000" | { grep -oF -- "$1" || true; } | wc -l | tr -d ' '; }
pr_steps_assigned() { pr_api GET "/tasks/$1/steps" | jget "sum(1 for s in (d if isinstance(d, list) else d.get('steps', [])) if s['kind'] == 'assigned')"; }
pr_pool_id() { pr_orch pool list --json | jget "next(p['id'] for p in (d if isinstance(d, list) else d.get('pools', [])) if p['name'] == '$1')"; }

# pr_until <seconds> '<shell expression>': evaluate it until it succeeds (every 0.25 s), false after the time.
pr_until() {
    local limit=$(( $1 * 4 )) i; shift
    for i in $(seq 1 "$limit"); do
        if eval "$*"; then return 0; fi
        sleep 0.25
    done
    return 1
}
# pr_wait <seconds> '<expression>': pr_until that records a failure (and goes on) instead of stopping the run when the time is up.
pr_diag() {   # what the board looked like when a wait ran out: every task not finished, and the last pool notices
    log "  DIAG open tasks:"; pr_snap
    python3 - "$PR_SNAP" <<'PY' 2>&1 | sed 's/^/    /'
import json, sys
t = json.load(open(sys.argv[1]))
t = t.get("tasks", []) if isinstance(t, dict) else t
for x in t:
    if x["status"] not in ("completed", "skipped", "cancelled"):
        print(x["id"], x["status"], x.get("assigned_to"), x.get("title"))
PY
    log "  DIAG server log (pool, route, warn, sleep, busy), last 25:"
    grep -iE "pool|route|warn|asleep|sleep|busy|waiting" "$TMPDIR_AT/server.log" 2>/dev/null | tail -25 | cut -c1-220 | sed 's/^/    /'
    log "  DIAG members and their sessions:"
    pr_orch subscribers 2>&1 | head -14 | sed 's/^/    /'
    log "  DIAG recent notices:"
    pr_api GET "/messages/all?limit=15" | jget "'\n'.join('    ' + (m.get('content') or '')[:160] for m in (d if isinstance(d, list) else d.get('messages', [])))" 2>&1
}
pr_wait() { pr_until "$@" || { fail "timed out after $1 s waiting for: ${*:2}"; pr_diag; }; return 0; }
# pr_retry <seconds> <command...>: the command until it succeeds; each failure's text is kept in PR_RETRIED (printed at the end), so a transient refusal is never silent.
PR_RETRIED=""
pr_retry() {
    local limit=$(( $1 * 4 )) i out; shift
    for i in $(seq 1 "$limit"); do
        if out=$("$@" 2>&1); then return 0; fi
        PR_RETRIED="$PR_RETRIED
[$*] $(echo "$out" | head -2 | tr '\n' ' ')"
        sleep 0.25
    done
    return 1
}
# pr_watch <seconds> <command...>: false at once if the command ever fails during the time (a thing that must stay true, seen across a whole routing tick).
pr_watch() {
    local limit=$(( $1 * 2 )) i; shift
    for i in $(seq 1 "$limit"); do
        "$@" || return 1
        sleep 0.5
    done
}
PR_TICK=24   # the server routes every 20 s on its own: a watch this long sees at least one full pass nobody asked for

# pr_work <title prefix>: while any task with that prefix is open, each member holding one claims and completes it, all
# members at once. Counts members holding two tasks at any look in PR_DOUBLE. False after ~3 minutes.
PR_DOUBLE=""
pr_work() {
    local prefix="$1" round id who pids open
    for round in $(seq 1 720); do
        pr_snap
        v=$(python3 "$PR_CHECK" "$PR_SNAP" holders "$prefix") || true
        [[ -n "$v" ]] && PR_DOUBLE="$PR_DOUBLE $v"
        open=$(python3 "$PR_CHECK" "$PR_SNAP" open "$prefix")
        [[ "$open" == 0 ]] && return 0
        pids=()
        while read -r id who; do
            [[ -n "$id" ]] || continue
            ( pw "$who" task claim "$id" && pw "$who" task complete "$id" ) >/dev/null 2>&1 &
            pids+=($!)
        done < <(python3 "$PR_CHECK" "$PR_SNAP" mine "$prefix")
        if [[ ${#pids[@]} -gt 0 ]]; then wait "${pids[@]}" || true; else sleep 0.25; fi
    done
    return 1
}
# Every task with the prefix is completed by the member it was assigned to, and was assigned exactly once.
pr_exactly_once() {
    local id bad=""
    for id in $(python3 "$PR_CHECK" "$PR_SNAP" ids "$1"); do
        [[ "$(pr_steps_assigned "$id")" == 1 ]] || bad="$bad #$id(assigned $(pr_steps_assigned "$id")x)"
        [[ "$(pr_api GET "/tasks/$id" | jget "d['status'] + ':' + (d.get('completed_by') or '') + ':' + (d.get('assigned_to') or '')" | awk -F: '{print ($1=="completed" && $2==$3) ? "ok" : "bad"}')" == ok ]] || bad="$bad #$id(not completed by its assignee)"
    done
    [[ -z "$bad" ]] || { echo "$bad"; return 1; }
}
PR_ADD_FAIL=""; PR_ADD_ALL=""
pr_add_all() {  # <prefix> <count> <pool or "">: that many tasks added at once (all in flight together); a failed add is recorded in PR_ADD_FAIL
    local i pids=() d="$TMPDIR_AT/pr-add"
    mkdir -p "$d"; rm -f "$d"/*
    for i in $(seq 1 "$2"); do
        ( if [[ -n "$3" ]]; then pr_orch task add "$1$i" --pool "$3"; else pr_orch task add "$1$i"; fi >"$d/$i.out" 2>&1 || echo "$1$i: $(cat "$d/$i.out")" >"$d/$i.fail" ) &
        pids+=($!)
    done
    wait "${pids[@]}" || true
    PR_ADD_FAIL=$(cat "$d"/*.fail 2>/dev/null | head -3 || true)
    PR_ADD_ALL="$PR_ADD_ALL$PR_ADD_FAIL"
}
pr_all_busy() {  # every member of the first N is holding a task
    local n="$1" i held; pr_snap; held=$(python3 "$PR_CHECK" "$PR_SNAP" held "*")
    for i in $(seq 1 "$n"); do grep -qx "PW$i" <<<"$held" || return 1; done
}
pr_free() {  # <member...>: they hold nothing (claim and complete whatever they were given)
    local m id
    for m in "$@"; do
        for id in $(python3 "$PR_CHECK" "$PR_SNAP" mine "*" | awk -v m="$m" '$2==m {print $1}'); do pw "$m" task claim "$id" >/dev/null 2>&1; pw "$m" task complete "$id" >/dev/null 2>&1; done
    done
}
pr_term_has() { capture "${PW_NAME[$1]}" "${PW_SID[$1]}" | tr -d '\n' | grep -qF -- "$2"; }
pr_hold() {  # <member> <title>: the member is given the task directly (not through a pool), claims it, and is busy
    local id; id=$(pr_orch task add "$2" --assignee "$1" | task_id)
    pw "$1" task claim "$id" >/dev/null
    echo "$id"
}

log "Pool routing: fresh board, $PR_N mock-agent members, real CLI..."

# ── Setup: the Orchestrator and eight members, seated by the Operator ───
# The Orchestrator is launched onto this board (the Operator's seat for the switch must be an agent the launch path put on it).
mkdir -p "$TMPDIR_AT/work-pool-orch/agent"
PR_ORCH_L=$(api POST "/api/sessions/launch" -d "{\"working_dir\": \"$(coral_test_native_path "$TMPDIR_AT/work-pool-orch/agent")\", \"agent_type\": \"claude\", \"display_name\": \"Pool Orchestrator\", \"board_name\": \"$PR_BOARD\"}")
PR_ORCH_SID=$(echo "$PR_ORCH_L" | jget "d.get('session_id','')")
[[ -n "$PR_ORCH_SID" ]] || { log "ERROR: the Orchestrator did not launch onto the board: $PR_ORCH_L"; exit 1; }
PR_ORCH_SESS="claude-$PR_ORCH_SID"
PR_BOARD_ID=$(echo "$PR_ORCH_L" | jget "d.get('board_id') or d.get('board') or ''")
[[ -n "$PR_BOARD_ID" ]] || { log "ERROR: the launch named no board id: $PR_ORCH_L"; exit 1; }
operator_seat "$PR_BOARD" "$PR_ORCH_SESS" "Pool Orchestrator" Orchestrator
for n in $(seq 1 "$PR_N"); do
    mkdir -p "$TMPDIR_AT/work-pool$n/agent"
    # Launched onto the board (the Orchestrator's wake and sleep act only on agents the launch seated there), named PW<n>: its subscriber name on the board.
    L=$(api POST "/api/sessions/launch" -d "{\"working_dir\": \"$(coral_test_native_path "$TMPDIR_AT/work-pool$n/agent")\", \"agent_type\": \"claude\", \"display_name\": \"PW$n\", \"board_id\": \"$PR_BOARD_ID\"}")
    PW_SID[n]=$(echo "$L" | jget "d.get('session_id','')")
    PW_NAME[n]=$(echo "$L" | jget "d.get('name') or d.get('agent_name') or ''")
    PW_SESS[n]=$(echo "$L" | jget "d.get('session_name') or ('claude-' + d.get('session_id',''))")
    [[ -n "${PW_SID[n]}" ]] || { log "ERROR: member $n did not launch: $L"; exit 1; }
    operator_seat "$PR_BOARD" "${PW_SESS[n]}" "PW$n" Developer
done
check "pool: the Orchestrator and $PR_N members are seated" '[[ -n "${PW_SESS[$PR_N]}" && "$(pr_orch pool list --json | jget "len([p for p in (d if isinstance(d, list) else d.get(\"pools\", []))])")" -ge 1 ]]'
MEMBERS_ALL=$(printf 'PW%s,' $(seq 1 "$PR_N")); MEMBERS_ALL="${MEMBERS_ALL%,}"
pr_orch pool add Backend >/dev/null
pr_orch pool members Backend --add "$MEMBERS_ALL" >/dev/null

# ── a: 50 tasks at once, 8 free members ─────────────────────────────────
log "Pool a: 50 tasks added at once..."
PR_DOUBLE=""
pr_add_all A 50 Backend
check "pool a: all 50 adds went through and all 50 tasks exist" '[[ -z "$PR_ADD_FAIL" && "$(pr_chk A open)" == 50 ]]' "$PR_ADD_FAIL / open=$(pr_chk A open)"
pr_wait 60 'pr_all_busy "$PR_N"'; check "pool a: all $PR_N members are given a task at once" 'pr_all_busy "$PR_N"'
check "pool a: all 50 are done" 'pr_work A'
check "pool a: no member ever held two tasks at a time" '[[ -z "$PR_DOUBLE" ]]' "$PR_DOUBLE"
OUT=$(pr_exactly_once A) || true
check "pool a: each task was assigned exactly once and done by its assignee" '[[ -z "$OUT" ]]' "$OUT"

# ── b: members freeing at the same instant ───────────────────────────────
log "Pool b: eight members free together..."
PR_DOUBLE=""
pr_add_all B1_ "$PR_N" Backend   # one each
pr_wait 60 'pr_all_busy "$PR_N"'
pr_add_all B2_ 16 Backend         # waiting: no member is free
pr_snap
check "pool b: the 16 extra tasks wait with no free member" '[[ "$(python3 "$PR_CHECK" "$PR_SNAP" unassigned B2_)" == 16 ]]' "$(python3 "$PR_CHECK" "$PR_SNAP" unassigned B2_)"
for who in $(seq 1 "$PR_N"); do   # each claims the task it was given
    id=$(python3 "$PR_CHECK" "$PR_SNAP" mine B1_ | awk -v m="PW$who" '$2==m {print $1}')
    [[ -n "$id" ]] && pw "PW$who" task claim "$id" >/dev/null 2>&1
done
# Free all eight in the same instant: three complete, three send for review, two are cancelled by the Orchestrator.
pids=()
pr_snap
for who in $(seq 1 "$PR_N"); do
    id=$(python3 "$PR_CHECK" "$PR_SNAP" mine B1_ | awk -v m="PW$who" '$2==m {print $1}')
    [[ -n "$id" ]] || continue
    case $who in
        1|2|3) ( pw "PW$who" task complete "$id" ) >/dev/null 2>&1 & ;;
        4|5|6) ( pw "PW$who" task submit-review "$id" --reason "review pending" --no-tests "pool stress" ) >/dev/null 2>&1 & ;;
        *)     ( pr_orch task cancel "$id" --message "stress" ) >/dev/null 2>&1 & ;;
    esac
    pids+=($!)
done
wait "${pids[@]}" || true
check "pool b: the 16 waiting tasks are all done, none lost" 'pr_work B2_'
check "pool b: no member held two tasks at a time" '[[ -z "$PR_DOUBLE" ]]' "$PR_DOUBLE"
OUT=$(pr_exactly_once B2_) || true
check "pool b: each waiting task was assigned exactly once and done by its assignee" '[[ -z "$OUT" ]]' "$OUT"
B_LOST=""; B_TWICE=""
for id in $(python3 "$PR_CHECK" "$PR_SNAP" ids B1_); do
    st=$(pr_api GET "/tasks/$id" | jget "d['status']")
    [[ "$st" == review_pending || "$st" == in_review || "$st" == completed || "$st" == skipped || "$st" == cancelled ]] || B_LOST="$B_LOST #$id($st)"
    [[ "$(pr_steps_assigned "$id")" == 1 ]] || B_TWICE="$B_TWICE #$id"
done
check "pool b: the first eight each ended as completed, in review or cancelled (skipped), assigned once" '[[ -z "${B_LOST:-}" && -z "${B_TWICE:-}" ]]' "lost=${B_LOST:-} twice=${B_TWICE:-}"
for id in $(python3 "$PR_CHECK" "$PR_SNAP" ids B1_); do   # the reviews are approved so nobody is left holding one
    [[ "$(pr_api GET "/tasks/$id" | jget "d['status']")" == review_pending ]] && pr_orch task complete "$id" >/dev/null 2>&1 || true
done

# ── c: tasks with no assignee: the Team pool ─────────────────────────────
log "Pool c: tasks with no assignee..."
PR_DOUBLE=""
pr_add_all C 8 ""
check "pool c: each unassigned task is given to exactly one member, all done" 'pr_work C'
check "pool c: no member held two" '[[ -z "$PR_DOUBLE" ]]' "$PR_DOUBLE"
OUT=$(pr_exactly_once C) || true
check "pool c: each task assigned exactly once to a member" '[[ -z "$OUT" ]]' "$OUT"
check "pool c: no @notify-all line anywhere on the board" '[[ "$(pr_msgs "@notify-all")" == 0 ]]' "$(pr_msgs "@notify-all")"

# ── d: priorities ─────────────────────────────────────────────────────────
log "Pool d: priority order..."
pr_orch pool add Solo >/dev/null; pr_orch pool members Solo --add PW1 >/dev/null
D0=$(pr_orch task add "D0 holder" --pool Solo | task_id)
pr_wait 30 '[[ "$(pr_chk "D0 holder" assignee)" == PW1 ]]'
pw PW1 task claim "$D0" >/dev/null
for spec in "D_low1:low" "D_med1:medium" "D_crit:critical" "D_high:high" "D_med2:medium" "D_low2:low"; do
    pr_orch task add "${spec%%:*}" --priority "${spec##*:}" --pool Solo >/dev/null
done
ORDER=""; D_T0=$(date +%s); D_LAT=""
pw PW1 task complete "$D0" >/dev/null
log "  d: the complete call took $(( $(date +%s) - D_T0 )) s"
for i in 1 2 3 4 5 6; do
    pr_wait 30 '[[ "$(pr_chk D_ mine | wc -l | tr -d " ")" == 1 ]]'
    D_LAT="$D_LAT $(( $(date +%s) - D_T0 ))s"
    pr_snap
    line=$(python3 "$PR_CHECK" "$PR_SNAP" mine "D_")
    id=${line%% *}
    ORDER="$ORDER $(pr_api GET "/tasks/$id" | jget "d['title']")"
    pw PW1 task claim "$id" >/dev/null; pw PW1 task complete "$id" >/dev/null; D_T0=$(date +%s)
done
log "  d: seconds from each completion to the next routing:$D_LAT"
check "pool d: critical, then high, then medium (oldest first), then low (oldest first)" '[[ "$ORDER" == " D_crit D_high D_med1 D_med2 D_low1 D_low2" ]]' "$ORDER"

# ── e: no free member: the tasks wait quietly ─────────────────────────────
log "Pool e: no free member..."
pr_orch pool add Idle >/dev/null; pr_orch pool members Idle --add PW2 >/dev/null
E0=$(pr_hold PW2 "E0 holder")
for i in 1 2 3 4; do pr_orch task add "E$i" --pool Idle >/dev/null; done
e_quiet() { [[ "$(pr_chk E unassigned)" == 4 ]] && ! pr_term_has 2 "Task #$(python3 "$PR_CHECK" "$PR_SNAP" ids E | awk '{print $1}')" ; }
check "pool e: the 4 tasks wait, unassigned, and nothing about them is typed into the member's terminal, across a full routing pass" 'pr_watch "$PR_TICK" e_quiet'
EORDER=""
pw PW2 task complete "$E0" >/dev/null
for i in 1 2 3 4; do
    pr_wait 60 '[[ "$(pr_chk E mine | grep -vc "^$E0 " || true)" -ge 1 ]]'
    pr_snap
    one=$(python3 "$PR_CHECK" "$PR_SNAP" mine "E" | grep -v "^$E0 ")
    [[ $(echo "$one" | grep -c .) == 1 && "$(python3 "$PR_CHECK" "$PR_SNAP" unassigned E)" == $((4 - i)) ]] || EBAD="${EBAD:-} step$i"
    id=${one%% *}; EORDER="$EORDER $(pr_api GET "/tasks/$id" | jget "d['title']")"
    pw PW2 task claim "$id" >/dev/null; pw PW2 task complete "$id" >/dev/null
done
check "pool e: they route one by one, each only after the member freed" '[[ -z "${EBAD:-}" && "$EORDER" == " E1 E2 E3 E4" ]]' "bad=${EBAD:-} order=$EORDER"

# ── f: wake and launch ────────────────────────────────────────────────────
log "Pool f: launch, wake and the caps..."
HELPER_DIR="$TMPDIR_AT/work-helper"; mkdir -p "$HELPER_DIR"
check "pool f: save worker Helper" '[[ "$(pr_api POST "/workers" -d "{\"name\":\"Helper\",\"role\":\"Developer\",\"purpose\":\"pool stress\",\"agent_type\":\"claude\",\"instructions\":\"Do the task.\",\"working_dir\":\"$(coral_test_native_path "$HELPER_DIR")\"}" -o /dev/null -w "%{http_code}")" == 20[01] ]]'
pr_orch pool add Cold >/dev/null; pr_orch pool members Cold --add PW6 >/dev/null
pr_orch pool set Cold --template Helper >/dev/null
F0=$(pr_hold PW6 "F0 holder")
for i in 1 2 3; do pr_orch task add "F$i" --pool Cold >/dev/null; done
launches() { pr_msgs "launched Helper"; }
f_cold() { [[ "$(launches)" == 0 ]] && [[ "$(pr_chk F unassigned)" == 3 ]]; }
check "pool f: auto-launch is off by default: nothing launches for 3 waiting tasks, across a full routing pass" 'pr_watch "$PR_TICK" f_cold'
CID=$(pr_pool_id Cold)
check "pool f: the Orchestrator may not turn auto-launch on" '[[ "$(pr_orch pool set Cold --auto-launch on >/dev/null 2>&1; echo $?)" != 0 ]]'
check "pool f: the Operator turns auto-launch on" '[[ "$(pr_api PUT "/pools/$CID/launch" -d "{\"auto_launch\":true}" -o /dev/null -w "%{http_code}")" == 200 ]]'
f_switch_off() { [[ "$(launches)" == 0 ]] && [[ "$(pr_chk F unassigned)" == 3 ]]; }
check "pool f: with the Operator's switch off nothing launches, across a full routing pass" 'pr_watch "$PR_TICK" f_switch_off'
check "pool f: the board says once per task why it waits (switch off)" '[[ "$(pr_msgs "is off.")" -ge 1 && "$(pr_msgs "waits in pool Cold: the Operator")" == 3 ]]' "$(pr_msgs "waits in pool Cold: the Operator")"
# The switch on, a cap of two an hour: three waiting tasks start two workers; the third waits and the board says so once.
pr_grant() { pr_api PUT "/orchestrator-grant" -d "{\"enabled\":true,\"stop_enabled\":true,\"seat_session\":\"$PR_ORCH_SID\",\"max_per_hour\":$1,\"max_live\":50,\"idle_minutes\":30}"; }
PR_GRANT_OUT=$(pr_grant 2)
check "pool f: grant on, 2 an hour (the Operator's switch)" '[[ "$PR_GRANT_OUT" == *"\"enabled\":true"* ]]' "$PR_GRANT_OUT"
pr_wait 120 '[[ "$(launches)" -ge 2 ]]'
check "pool f: with the switch on and a cap of 2, two workers start for three waiting tasks" '[[ "$(launches)" -ge 2 ]]'
f_cap() { [[ "$(launches)" == 2 ]]; }
check "pool f: the cap holds: still two workers after a full routing pass, one task waits" 'pr_watch "$PR_TICK" f_cap && [[ "$(pr_chk F unassigned)" == 1 ]]'
check "pool f: the board said once that the hourly limit holds the third task" '[[ "$(pr_msgs "the hourly limit of launches and wakes")" == 1 ]]' "$(pr_msgs "the hourly limit of launches and wakes")"
check "pool f: each launched worker took its own task" '[[ "$(pr_chk F mine | grep -c "Helper")" == 2 ]]' "$(pr_chk F mine)"
PR_GRANT_OUT=$(pr_grant 20)
check "pool f: the cap raised to 20 an hour" '[[ "$PR_GRANT_OUT" == *"\"max_per_hour\":20"* ]]' "$PR_GRANT_OUT"
pr_wait 120 '[[ "$(launches)" -ge 3 ]]'
check "pool f: with room again the third waiting task starts the third worker, never more workers than tasks" '[[ "$(launches)" -ge 3 ]]'
f_three() { [[ "$(launches)" == 3 ]]; }
check "pool f: no fourth worker" 'pr_watch "$PR_TICK" f_three'
pw PW6 task complete "$F0" >/dev/null || true
for id in $(python3 "$PR_CHECK" "$PR_SNAP" ids F); do   # the launched workers' tasks: the Orchestrator closes them
    st=$(pr_api GET "/tasks/$id" | jget "d['status']"); [[ "$st" == completed ]] || pr_orch task complete "$id" >/dev/null 2>&1 || true
done
# A sleeping member is woken before any launch.
pr_orch pool add Wake >/dev/null; pr_orch pool members Wake --add PW3,PW4 >/dev/null
pr_orch pool set Wake --template Helper >/dev/null
WID=$(pr_pool_id Wake)
pr_api PUT "/pools/$WID/launch" -d '{"auto_launch":true}' -o /dev/null
W0=$(pr_hold PW4 "W0 holder")
pr_orch sleep PW3 >/dev/null
LAUNCHES_BEFORE=$(launches)
WK=$(pr_orch task add "W1" --pool Wake | task_id)
pr_wait 120 '[[ "$(pr_msgs "woke PW3 for pool Wake to take task #$WK")" -ge 1 ]]'
check "pool f: a sleeping member is woken for the waiting task" '[[ "$(pr_msgs "woke PW3 for pool Wake to take task #$WK")" -ge 1 ]]'
check "pool f: nobody was launched for it" '[[ "$(launches)" == "$LAUNCHES_BEFORE" ]]'
pr_wait 120 '[[ "$(pr_chk W1 assignee)" == PW3 ]]'
check "pool f: the woken member got the task" '[[ "$(pr_chk W1 assignee)" == PW3 ]]'
check "pool f: the woken member claims and finishes it" 'pr_retry 30 pw PW3 task claim "$WK" && pr_retry 30 pw PW3 task complete "$WK"'
check "pool f: the member that was busy finishes its own task" 'pr_retry 30 pw PW4 task complete "$W0"'

# ── g: pool edits while tasks are routed ────────────────────────────────
log "Pool g: members removed while tasks are routed..."
PR_DOUBLE=""
pr_orch pool add Edit >/dev/null; pr_orch pool members Edit --add PW1,PW2,PW3,PW4 >/dev/null
pr_add_all G 20 Edit &
GADD=$!
pr_wait 60 '[[ "$(pr_chk G mine | wc -l | tr -d " ")" -ge 1 ]]'
pr_orch pool members Edit --remove PW1,PW2 >/dev/null
REMOVED_AT=$(python3 -c "import datetime; print(datetime.datetime.now(datetime.timezone.utc).isoformat())")
wait "$GADD" || true
check "pool g: every task is done, none lost" 'pr_work G'
check "pool g: no member held two" '[[ -z "$PR_DOUBLE" ]]' "$PR_DOUBLE"
GBAD=""
for id in $(python3 "$PR_CHECK" "$PR_SNAP" ids G); do
    line=$(pr_api GET "/tasks/$id/steps" | jget "'|'.join((s.get('detail') or '') + '@' + s['at'] for s in (d if isinstance(d, list) else d.get('steps', [])) if s['kind'] == 'assigned')")
    case "$line" in *"|"*) GBAD="$GBAD #$id(assigned twice)";; esac
    python3 - "$line" "$REMOVED_AT" <<'PY' || GBAD="$GBAD #$id(went to a removed member after the removal)"
import sys, datetime
who, at = sys.argv[1].split("@", 1)
cut = datetime.datetime.fromisoformat(sys.argv[2])
t = datetime.datetime.fromisoformat(at.replace("Z", "+00:00"))
if t.tzinfo is None: t = t.replace(tzinfo=datetime.timezone.utc)
sys.exit(1 if who in ("PW1", "PW2") and t > cut else 0)
PY
done
check "pool g: each assigned once, and none to PW1 or PW2 after they were removed" '[[ -z "$GBAD" ]]' "$GBAD"

# ── h: the server restarted mid-run ─────────────────────────────────────
log "Pool h: restart the server mid-run..."
PR_DOUBLE=""
pr_orch pool add Restart >/dev/null; pr_orch pool members Restart --add "$MEMBERS_ALL" >/dev/null
pr_add_all H 30 Restart
pr_wait 60 'pr_all_busy "$PR_N"'
kill "$SERVER_PID" 2>/dev/null || true
wait "$SERVER_PID" 2>/dev/null || true
start_server
wait_for_server
pr_wait 60 '[[ "$(pr_chk H open 2>/dev/null)" == 30 ]]'
check "pool h: after the restart the board answers and still has all 30 tasks" '[[ "$(pr_chk H open 2>/dev/null)" == 30 ]]'
check "pool h: every task is done" 'pr_work H'
check "pool h: no member held two" '[[ -z "$PR_DOUBLE" ]]' "$PR_DOUBLE"
OUT=$(pr_exactly_once H) || true
check "pool h: each task was assigned exactly once across the restart" '[[ -z "$OUT" ]]' "$OUT"
check "pool: every concurrent task add went through" '[[ -z "$PR_ADD_ALL" ]]' "$PR_ADD_ALL"
[[ -z "$PR_RETRIED" ]] || log "retried refusals (each succeeded later): $PR_RETRIED"
set -e
log "Pool routing scenarios finished"
