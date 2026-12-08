# Shared by the scripted mock agents of the playbook workflow test (#25117). Run by cmd/mock-agent as the agent: every command is the real coral-board, with the agent's own session token.
DIR="$(cd "$(dirname "$0")" && pwd)"
. "$(dirname "$0")/env.sh"
ME="${MOCK_AGENT_NAME:-agent}"
STEPS="$DIR/steps.log"
cb() { "$MOCK_AGENT_CORAL_BOARD" "$@"; }
step() { printf '%s\t%s\n' "$ME" "$*" >> "$STEPS"; echo "[$ME] $*"; }
fail() { step "FAILED: $*"; exit 1; }
# jq-free: python reads JSON on stdin and prints the expression's value.
jv() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
# wait_for "what" command...: polls the command every second up to 120 s.
wait_for() {
    what="$1"; shift
    n=0
    until "$@" >/dev/null 2>&1; do
        n=$((n+1)); [ "$n" -gt 120 ] && fail "timed out waiting for $what"
        sleep 1
    done
}
# task_status ID prints the task's status.
task_status() { cb task show "$1" --json | jv "d.get('status','')"; }
has_status() { [ "$(task_status "$1")" = "$2" ]; }
# my_open_task prints the id of the oldest task assigned to me that is not finished, or fails.
my_open_task() {
    cb task list --json | jv "next(str(t['id']) for t in sorted(d, key=lambda t: t['id']) if t.get('assigned_to')=='$ME' and t.get('status') in ('pending','in_progress','changes_requested'))"
}
created_id() { sed -n 's/.*Created [Tt]ask #\([0-9]*\).*/\1/p' | head -1; }
