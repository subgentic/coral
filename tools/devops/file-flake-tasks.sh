#!/usr/bin/env bash
# file-flake-tasks.sh <run-id> [--dry-run] [--goal N]: after a gate run, files a task for every suite that passed only on a second try (task #24960).
# Every pass on a second try gets a task: the runner's own retry (status flaky; in cdp-gate it no longer fails the gate, task #27573) and a re-run of a
# part (a suite red in cdp-<part>-a1 and green in cdp-<part>-a2, which still fails the gate). notes-commit.sh runs this on the gated commit's cdp-gate run. Each task is titled "Flake: <suite>", carries the test,
# the commit, the run and the first failure's output, and goes to $FLAKE_ASSIGNEE (default Orchestrator) on goal --goal N, else $FLAKE_GOAL, else 386 (the test
# audit goal; a board that requires a goal refuses a task without one, task #30210); an open task with that title is not filed twice.
# Works for cdp-gate and for windows-tests (every artifact that holds a results.json). Needs gh and coral-board. Exit 3 when flakes were found.
set -euo pipefail
run="${1:-}"; shift || true
[[ "$run" =~ ^[0-9]+$ ]] || { echo "usage: file-flake-tasks.sh <run-id> [--dry-run] [--goal N]" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d /tmp/flakes.XXXXXX)"
trap 'rm -rf "$tmp"' EXIT
gh run download "$run" -D "$tmp" -p 'cdp-*' -p 'windows-*' >/dev/null 2>&1 || true
commit="$(gh run view "$run" --json headSha -q .headSha 2>/dev/null || true)"
files=()
while IFS= read -r f; do files+=("$f"); done < <(find "$tmp" -name results.json | sort)
[ "${#files[@]}" -gt 0 ] || { echo "no results.json in run $run's artifacts: nothing to read" >&2; exit 2; }
exec python3 "$here/../../tests/ci/gate_flakes.py" --commit "$commit" --run "$run" --file-tasks "$@" "${files[@]}"
