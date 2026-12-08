. "$(dirname "$0")/lib.sh"
for i in $KINDS; do
    wait_for "a review task" my_open_task
    R=$(my_open_task)
    step "review task $R"
    # The review task names the task under review in its title or body: approve that one.
    cb task show "$R" --json > "$DIR/review-$R.json"
    T=$(jv "__import__('re').search(r'#(\d+)', d.get('title','')+' '+d.get('body','')).group(1)" < "$DIR/review-$R.json") || fail "review task $R names no task"
    cb post --task "$T" "Reviewing task #$T." >/dev/null
    cb task approve "$T" --note "looks right" >/dev/null || fail "approve $T"
    step "approved task $T"
    wait_for "task $T completed" has_status "$T" completed
done
