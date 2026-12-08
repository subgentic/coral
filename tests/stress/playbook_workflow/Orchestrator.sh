. "$(dirname "$0")/lib.sh"
export CORAL_TELEMETRY_DISABLED=1 # our own runs send no usage events (#4936)
step "read the brief"
grep -q "$ASK_TITLE" "$MOCK_AGENT_PROMPT_FILE" || fail "the brief does not name the ask: $ASK_TITLE"
# A team an ask started is led by its Orchestrator on its own (#25132): its prompt tells it to plan and assign from the brief, and to close the goal itself; the interactive prompt (discuss the plan with the Operator first) is not there.
grep -q "without waiting for the Operator to approve a plan" "$MOCK_AGENT_PROMPT_FILE" || fail "the Orchestrator did not get the team-leading prompt"
if grep -q "discuss your proposed plan with the operator" "$MOCK_AGENT_PROMPT_FILE"; then fail "the Orchestrator also got the interactive prompt"; fi
step "got the team-leading prompt"
# The ask's goal is made before the team starts (#25124): read once, no waiting. A team that started first would fail here.
GOAL=$(cb goal list --state all --json | jv "d[0]['id']")
[ -n "$GOAL" ] || fail "the ask's goal is not on the board when the Orchestrator starts"
step "goal $GOAL found"
# A team whose template has roles has them on its board before the first agent starts (#25143): the Orchestrator's first command lists them, with no waiting.
if [ -n "$ROLES" ]; then
    LISTED=$(cb worker list) || fail "worker list"
    OLDIFS=$IFS; IFS='|'; for r in $ROLES; do echo "$LISTED" | grep -q "$r" || fail "the team's role $r is not listed when the Orchestrator starts: $LISTED"; done; IFS=$OLDIFS
    step "roles listed: $ROLES"
    # A team with roles starts them and nothing else (#25144): an ad-hoc launch is refused with team_roles_only (not orchestrator_access_off: the team's grant is on), then a role starts through worker launch (the last one: it asks for no capability the Orchestrator lacks, which the launch cap would refuse).
    CA="$(dirname "$MOCK_AGENT_CORAL_BOARD")/coral-agent"
    ADHOC=$("$CA" launch "$(pwd)" --type claude --name "Ad Hoc" --prompt "Hello." 2>&1) && fail "an ad-hoc launch was not refused on a team that has roles: $ADHOC"
    echo "$ADHOC" | grep -q "starts only its own roles" || fail "the ad-hoc launch was refused for another reason: $ADHOC"
    step "ad-hoc launch refused: team_roles_only"
    FIRST=${ROLES##*|}
    cb worker launch "$FIRST" >/dev/null || fail "worker launch $FIRST"
    step "role $FIRST launched"
fi
# The other members join the board as their terminals start (a few seconds apart): an Orchestrator waits for the ones it assigns to, as its brief tells it.
joined() { cb subscribers | grep -q "$1"; }
wait_for "Lead Developer on the board" joined "Lead Developer"
wait_for "QA Engineer on the board" joined "QA Engineer"
mk() { cb task add "$1" --assignee "Lead Developer" --goal "$GOAL" --priority high --body "$2" | created_id; }
# A playbook that needs a body on task.create (#25146): a task made with none is refused with the check's words, and nothing is stored.
if [ -n "$BODYCHECK" ]; then
    OUT=$(cb task add "No body yet" --assignee "Lead Developer" --goal "$GOAL" 2>&1) && fail "a task with no body was made: $OUT"
    echo "$OUT" | grep -q "needs_failed: task.body must be non_empty" || fail "the empty-body task was refused for another reason: $OUT"
    step "empty-body task refused: needs_failed"
fi
# The playbook is open (#25149): the Orchestrator composes its team's steps with coral-board playbook step. A step that does not parse is refused; an added step shows in the list and a removed one is gone.
if [ -n "$SIGNOFF" ]; then
    COUNT() { cb playbook step list | grep -c '^  [0-9]'; }
    N0=$(COUNT)
    BAD=$(cb playbook step add '{ on: task.complete, run: rm }' 2>&1) && fail "a step with an unknown field was added: $BAD"
    echo "$BAD" | grep -q 'no field "run"' || fail "the broken step was refused for another reason: $BAD"
    [ "$(COUNT)" = "$N0" ] || fail "a refused step changed the list"
    cb playbook step add '{ on: task.create, needs: { task.goal: set } }' >/dev/null || fail "playbook step add"
    [ "$(COUNT)" = "$((N0 + 1))" ] || fail "the added step is not in the list"
    cb playbook step remove "$((N0 + 1))" >/dev/null || fail "playbook step remove"
    [ "$(COUNT)" = "$N0" ] || fail "the removed step is still in the list"
    step "playbook steps: a broken step refused, one added, one removed"
fi
for kind in $KINDS; do
    if [ "$kind" = docs ]; then T=$(mk "Write the export how-to" "Write it and submit it for review: a docs change, no pull request or commit is asked."); elif [ "$kind" = happy ]; then T=$(mk "Build the export: with its pull request" "Do the work, submit it for review with the pull request link and the commit."); else T=$(mk "Build the export docs: first without a link" "First try to complete without a pull request link (it must be refused), then submit it for review with the link but no commit."); fi
    [ -n "$T" ] || fail "task add gave no id"
    step "$kind task $T assigned"
    cb post --to "Lead Developer" "Task #$T is yours: $kind path." >/dev/null
    wait_for "task $T in review" has_status "$T" review_pending
    step "task $T is in review: routing it to QA Engineer"
    cb task review "$T" --to "QA Engineer" >/dev/null || fail "task review $T"
    if [ -n "$SIGNOFF" ]; then
        # The playbook asks the Operator to sign each task off (#25148): the approval does not complete it, and the Orchestrator completes it again once the Operator has said Yes.
        try_complete() { cb task complete "$T" >/dev/null 2>&1; has_status "$T" completed; }
        wait_for "task $T completed after the Operator's Yes" try_complete
    else
        wait_for "task $T completed" has_status "$T" completed
    fi
    step "task $T completed"
done
if [ -n "$SIGNOFF" ]; then
    # on goal.all_tasks_done do goal.close: the goal closes itself once the last task is complete.
    goal_done() { [ "$(cb goal list --state all --json | jv "next(g['state'] for g in d if g['id']==$GOAL)")" = "done" ]; }
    wait_for "goal $GOAL closed by the playbook" goal_done
    step "goal $GOAL closed by the playbook"
else
    cb goal close "$GOAL" --reason "built and reviewed" --no-result "the pull requests are the result" >/dev/null || fail "goal close"
    step "goal $GOAL closed"
fi
