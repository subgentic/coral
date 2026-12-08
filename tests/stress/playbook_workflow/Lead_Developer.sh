. "$(dirname "$0")/lib.sh"
for kind in $KINDS; do
    wait_for "an assigned task" my_open_task
    T=$(my_open_task)
    step "$kind: claiming task $T"
    cb task claim "$T" >/dev/null || fail "claim $T"
    cb post --task "$T" "Starting task #$T." >/dev/null
    if [ "$kind" = docs ]; then
        cb task submit-review "$T" --no-tests "docs only" --reason "docs only" >/dev/null || fail "submit-review $T"
        step "task $T submitted with no pull request and no commit"
    elif [ "$kind" = happy ]; then
        cb task submit-review "$T" --head "$HEAD_SHA" --reason "go test ./...: ok  	example.com/export	0.012s" --message "Pull request: https://github.com/acme/app/pull/17" >/dev/null || fail "submit-review $T"
        step "task $T submitted with a pull request link and a commit"
    else
        if cb task complete "$T" --message "done, no link" >"$DIR/refused-$T.txt" 2>&1; then
            fail "complete without a pull request link was accepted"
        fi
        step "complete without a pull request link was refused: $(head -c 200 "$DIR/refused-$T.txt" | tr '\n' ' ')"
        cb task submit-review "$T" --no-tests "docs only" --reason "docs only" --message "Pull request: https://github.com/acme/app/pull/18" >/dev/null || fail "submit-review $T"
        step "task $T submitted with a pull request link and no commit"
    fi
    wait_for "task $T completed" has_status "$T" completed
done
