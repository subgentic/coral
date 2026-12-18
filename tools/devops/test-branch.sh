#!/usr/bin/env bash
# tools/devops/test-branch.sh <base> [options]: run only the tests a branch touches, print each pick with its reason, exit non-zero on a failure (task #27659).
# The plan and the runs are in test_branch.mjs next to this file (its header lists the options); the full gate still runs before every release.
exec node "$(dirname "$0")/test_branch.mjs" "$@"
