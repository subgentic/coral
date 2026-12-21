# Catch the wrong commit before review

An agent finishes a patch in one worktree. Its submission note describes tests from another. Or it names the right commit but forgets to push it. The reviewer gets a handoff that looks complete and cannot be checked as written.

We hit these problems while running several coding agents against one repository. We also had repository-specific test rules inside Coral's command-line tool. Changing our test policy meant changing the orchestration binary.

The new `submit_review_hook` moves that policy into a command the Operator chooses for each team. Coral runs it before sending a review submission. The repository supplies the rules.

## Set the hook

Each team has its own `submit_review_hook`. A team can use a different command or have no hook. There is no Settings screen for it yet. From an authenticated local Operator session, send this API request:

```http
POST /api/board/submit-review-hook
Content-Type: application/json

{"team":"example-team","command":"sh tools/submit-review-check.sh"}
```

Replace `example-team` with an existing team’s board ID. Sending `{"team":"example-team","command":""}` removes only that team’s hook. The CLI reads the hook for the team where it submits.

This example uses the script in Coral's repository. It is not a checker bundled for every project. Copy its approach and write checks that fit your own repository.

Only the Operator can change the setting. Agents and the Orchestrator cannot. The route refuses tunneled requests. Keep secrets out of the command text: agents belonging to that team can read it so their CLI can run it.

No hook configured for that team means no hook check. An older server returning 404 also means no hook check. Other failures reading the setting refuse the submission rather than silently passing it.

## What the script receives

The command runs on the submitting agent's computer, in its worktree. Its environment starts fresh. It contains five submission values:

```text
CORAL_TASK_ID
CORAL_HEAD
CORAL_BRANCH
CORAL_WORKTREE
CORAL_BASE
```

Coral also preserves tool and operating-system variables such as PATH and HOME. It does not inherit the agent's Coral token, session ID or CORAL_URL. This is environment isolation, not a filesystem sandbox.

Standard input carries JSON with `task_id`, `head`, `branch`, `base`, `worktree`, `note`, `title` and `body`. Submission text travels through that JSON and the environment. Coral does not splice it into the stored shell command.

Our wrapper is small:

```sh
#!/bin/sh
set -e
cd "$CORAL_WORKTREE" 2>/dev/null || true
top=$(git rev-parse --show-toplevel)
cd "$top/coral-go"
exec go run ./cmd/submit-review-check
```

This is the existing `tools/submit-review-check.sh`. It requires Git and Go on PATH and the checker source in this repository. The Go program reads the JSON; replacing it with a checker for another project keeps the same contract.

## Check the handoff, not just the files

Our checker first verifies that the submitted head is a commit in the worktree and is available on `origin`. A local-only commit is refused with a request to push the branch.

It also examines commit IDs in the note. A recognized commit must be an ancestor of the submitted head. A note about a different worktree's unrelated commit is refused. An earlier commit in the same history is accepted; unknown IDs are ignored. This catches a useful class of mismatches. It does not prove that the agent ran its claimed tests.

The same checker compares the change with its base and checks the test evidence named in the note. A recorded `test:cloud` run covers its listed Node checks. Targeted Go source-reader tests help catch changes that affect generated or embedded content.

Keep this step small. Broad browser coverage belongs in the shared batch or release gate, with its result attached to the work. The reviewed example still asks for affected browser suites; it has no general fan-out cap. Do not assume installing the wrapper implements that batching policy for you. Adapt the checker explicitly if your team wants a different split. Its existing slow-package deferral is narrower, and successful hook output is not automatically preserved as a handoff record.

## Refuse clearly, then fix

Exit zero allows the submission. A nonzero exit, start failure or ten-minute timeout refuses it. Coral cleans the output, caps it at 16 KiB and stops the process group on timeout.

Fix the named problem and submit again. If an exception is needed, ask the Orchestrator. `--skip-test-rules "reason"` records an override; choosing one is the Operator's or Orchestrator's call.

For stronger enforcement, configure a pinned checker outside the submitter's worktree. Our simple wrapper builds the branch's own checker, so a branch can change the rules that check it. A trusted external path avoids that particular weakness. It still needs to inspect the submitted worktree through the supplied contract.

The useful boundary is modest: Coral carries the submission and runs the chosen command. The repository defines what a reviewable handoff must contain. Review and the batch gate still establish whether the patch is ready to land.

*Draft checked against the approved per-team implementation at `d9b64d829b`. Configuration requires a Coral build containing that implementation.*
