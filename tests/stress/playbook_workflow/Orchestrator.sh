. "$(dirname "$0")/lib.sh"
step "read the brief"
grep -q "$ASK_TITLE" "$MOCK_AGENT_PROMPT_FILE" || fail "the brief does not name the ask: $ASK_TITLE"
# The ask's team starts before its goal is made (#25117 finding): wait for the goal, as the brief tells an Orchestrator to read again.
have_goal() { cb goal list --json | jv "d[0]['id']"; }
wait_for "the ask's goal" have_goal
GOAL=$(have_goal)
step "goal $GOAL found"
mk() { cb task add "$1" --assignee "Lead Developer" --goal "$GOAL" --priority high --body "$2" | created_id; }
for kind in $KINDS; do
    if [ "$kind" = docs ]; then T=$(mk "Write the export how-to" "Write it and submit it for review: a docs change, no pull request or commit is asked."); elif [ "$kind" = happy ]; then T=$(mk "Build the export: with its pull request" "Do the work, submit it for review with the pull request link and the commit."); else T=$(mk "Build the export docs: first without a link" "First try to complete without a pull request link (it must be refused), then submit it for review with the link but no commit."); fi
    [ -n "$T" ] || fail "task add gave no id"
    step "$kind task $T assigned"
    cb post --to "Lead Developer" "Task #$T is yours: $kind path." >/dev/null
    wait_for "task $T in review" has_status "$T" review_pending
    step "task $T is in review: routing it to QA Engineer"
    cb task review "$T" --to "QA Engineer" >/dev/null || fail "task review $T"
    wait_for "task $T completed" has_status "$T" completed
    step "task $T completed"
done
cb goal close "$GOAL" --reason "built and reviewed" --no-result "the pull requests are the result" >/dev/null || fail "goal close"
step "goal $GOAL closed"
