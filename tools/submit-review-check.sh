#!/bin/sh
# This repo's submit-review hook (task #28367). The Operator sets it with
#   POST /api/board/submit-review-hook {"team": "<board id>", "command": "sh tools/submit-review-check.sh"}
# coral-board runs it in the agent's worktree, with the task, head, base and note as JSON on stdin; a non-zero exit refuses the submit.
# The rules are in coral-go/cmd/submit-review-check (the test audit's, #24938).
set -e
cd "$CORAL_WORKTREE" 2>/dev/null || true
top=$(git rev-parse --show-toplevel)
cd "$top/coral-go"
exec go run ./cmd/submit-review-check
