# Task workflows and completion artifacts

A task records an assignment, its owner, prerequisites and result. Use one task
for a bounded change; add dependent tasks when a real handoff or separate
acceptance decision is useful. Build → Test → Release below is an example, not
a mandatory workflow. A completed task does not change into the next stage.
Each task keeps its instructions, inputs and completion evidence. Team tasks (`coral-board task`) and personal tasks
(`coral-agent task`) use the same workflow engine and lifecycle rules.

Only the human Operator or registered orchestrator creates or reassigns shared board tasks, including
retries and drafts. Workers keep ownership through corrections and coordinate
directly; ask the orchestrator for additional assignments. Claim and completion
remain available to workers. Personal planning is unchanged.

Personal tasks are scoped to the current agent session. They support the same
dependency conditions, required outputs, immutable artifacts, outcomes, retries,
and default instructions. One personal task may be in progress at a time.
Dependencies and retry/parent references must stay within that session; use a
team board for work spanning agents. Personal tasks cannot be reassigned.

Existing personal task IDs, session ownership, history, and timestamps are
preserved automatically. Previously active tasks remain active; finish them
before claiming another. Repeated completion and reopening a finished personal
task are now rejected, just as for board tasks. Create a new retry instead.
Finished task records cannot be deleted; unstarted tasks can be deleted only
when no other task references them.

For personal creation/claim/completion examples, substitute `coral-agent task` and
omit `--assignee`. Use `coral-agent task edit <id> --blocked-by '[123]'` to rewire an
unstarted task. `detail <id>` reads any task in the session; `current` reads the
active task. The dashboard displays workflow status and supports artifact
completion for personal tasks too.

See [Personal Tasks: CLI and API](agent-tasks.md) for the complete command and
HTTP reference, session identity, error responses, and migration behavior.

Every new personal or board task stores Coral's default workflow instructions. They
point agents to task requirements and upstream results, and explain how to report
results, failures, and required artifacts. `--workflow-instructions` appends
project-specific instructions. Claim, current, detail, and the dashboard show the
resulting instructions.

Teams can add [working-mode instructions](teams.md#team-working-modes) for shared
checkouts or worktrees, optional dependency guidance, and custom conventions.
These are snapshotted on first claim and retained through reassignment.

**Playbook workflow rules.** On a goal started by a [playbook](playbooks.md#task-rules-workflow-steps-and-tasks), `workflow.steps` (or the older `tasks.move` spelling; not both) can check shared board tasks (`applies_to: { task.scope: shared }`) at `warn` (records a rule warning), `require` (refuses the move with what is missing and the next step), or `off`:

- On `task.create`: `task.goal: set` (already on via board `require_goal`), `task.body: non_empty` or `{ min_chars: N }`, and `task.acceptance: present` (an `Acceptance` heading or checklist line). At `require`, missing checks refuse creation with `needs_failed`.
- On `task.submit_review` (and completion): `task.worktree: recorded` (recorded when started via `coral-board worker launch NAME --task N --worktree`), `task.evidence.pull_request: link`, `task.evidence.commit: sha`, and `by: [names or roles]` (at `require`, limits who may run `submit-review` or `complete` by member name or launched role; the Operator is always allowed, and `by` **never refuses a reviewer's `approve`**).
- On `task.complete`: `task.approvals: { count: N, from: [...] }` (at least `N` distinct non-author reviewers approving the current head; optional `from` restricts who counts to named members or launched roles).

Personal tasks (`coral-agent task`), tasks outside the playbook's goal, Coral-created review tasks, remote cross-team request tasks (at create), failed completions (`--outcome failed`), and `off` rules are exempt. Only the Operator can waive one rule on one task (`coral-board task waive <id> --rule <name> --reason "..."`). The remaining `workflow.steps` primitives `ask: operator.approve` and `on: goal.all_tasks_done` / `do: goal.close` are parsed and noted on intake, **not enforced yet**; see [Playbooks](playbooks.md#what-is-read-but-not-enforced-yet).

Tasks may also declare optional completion gates. **These are experimental and
disabled by default.** Unless the server operator sets
`CORAL_ENABLE_COMPLETION_CHECKS`, new gate declarations are rejected, no check
runner or repository fetch ever runs, gates never block ordinary completion, and
any gates already stored on a task are inactive (results are reported as
inactive). Existing declarations can still be cleared by an authorized amend.
`required_outputs` is a separate feature and is always enforced. When the
feature is enabled, `report`, `test_evidence`, and
`landed_revision` validate supplied artifacts; they are evidence contracts, not
independent execution proof. For independent server-owned checks, use a
registered `registered_check` with `check_id: go_test` or `git_ancestry` and a
candidate revision (`go_test` takes `packages`: up to 32 patterns inside the repository,
each `.` or starting with `./`, such as `./...` or `./internal/board`; never a flag, an
absolute path or `..`). Coral executes only those reviewed IDs in the configured
check workdir, stores the command/result/log digest, and rejects unavailable,
failed, stale, or unmerged checks. A caller cannot submit a passing check
result in the completion JSON. The local runner is bounded and secret-minimal;
production deployments still need an OS sandbox for stronger network/process
isolation.

## Orchestrator capability map

The compact default orchestrator guidance points to the queue operations that
are easy to miss:

- `task detail <id>` and `task current` read the authoritative requirements,
  dependency results, and inputs before acting; `task claim <id>` selects a
  named ready task and bare `task claim` selects ready assigned/FIFO work.
- Pass `--goal <id>` on boards that require a goal (`require_goal`), and use
  `--follow-up <id>` for follow-up work from a task (including a completed task:
  inherits goal, reviewers, and worker/assignee unless overridden).
- `--blocked-by` declares structured prerequisites (task IDs or JSON
  `'[{"task_id":1,"condition":"success","required_artifacts":["build"]}]'`),
  `--outputs` declares named handoff evidence, `--reviewers` / `--notify`
  set reviewers and completion notices, and `--after-review continue` makes an
  approval give the task back to its owner instead of completing it (see
  [Continue after approval](#continue-after-approval)). On both `coral-board` and `coral-agent`
  (`--blocked-by`, `--outputs`), repeating these flags keeps every value in order
  with duplicates dropped, and bad/empty/control-character values are refused
  before any request is sent. A prerequisite must be resolved before claim or
  completion can satisfy the workflow.
- Release labels (board tasks): planners (Operator or orchestrator) set
  `target_release` via `task add --target-release vX.Y.Z|next` or
  `task target-release <id> vX.Y.Z|next|none|inherit` (inherit follows the goal's `goal update --target-release`); `shipped_in` is derived from git
  and read-only. Filter with `task list --release vX.Y.Z` or
  `coral-board search --release vX.Y.Z`, and inspect both fields in `task show <id>`.
- Queue state commands (board tasks): `task park <id> --reason "..."` is for
  external waits only (Operator waits require `--ask <message-id>`);
  `task unpark <id>` resumes; `task release <id> [--keep]` returns work to the
  queue (unassigned, or `--keep` to leave it with its owner); `task wait-on <id>`
  (`--member NAME` or `--condition TEXT`, `--reason "..."`, or `--clear`) marks
  an in-team wait without parking.
- `task reassign`, `task cancel`, and revisioned `task amend` cover planned
  ownership, unfinished work, and authoritative body/instruction corrections.
  The board CLI does not expose late dependency/owner/output PATCH fields;
  the authorized backend PATCH remains available to the orchestrator. Once
  execution has started, a linked task is usually safer than rewriting the
  dependency graph.
- `submit-review` records a candidate, moves the task to `review_pending` (handed
  to the Orchestrator or reviewers), and frees the author's active slot at once;
  it does not accept the candidate. `release-review` remains only for legacy
  pre-v1.4.56 candidates that stayed `in_progress`. Only evidence-backed
  completion establishes success, and cancellation, reassignment, failure, or
  review pending are not success.

These are capabilities and judgment cues, not a mandatory process checklist.
Board instructions also cannot override a provider or sandbox approval denial.

Known product gaps remain separate from this guidance: there is no general
in-progress waiting state, no CLI for late dependency edits, restart recovery
for every external provider, and no universal integration gate. Script notices
and read acknowledgements are best-effort signals; they do not establish task
completion.

## From assignment to result

1. The Operator or registered Orchestrator creates a board task with a concrete
   result, optional owner, prerequisites and required output names. A draft is
   not claimable until published. Creating a retry is also a planning operation.
2. A worker reads `task detail ID`, then claims ready work. `task claim` checks
   work assigned to that worker before unassigned work, ordered by critical,
   high, medium, low priority and then task ID. `task claim ID` chooses a
   particular eligible task. Claims recheck dependencies atomically; a stale
   pending row cannot bypass a prerequisite or hide later ready work.
   Task-specific assignment notices and reminders include `task claim ID` so the
   command selects the named task. Generic availability notices keep `task claim`
   and normal queue ordering. A named claim still enforces ownership, prerequisites,
   and the one-active-task limit; it never cancels other queued assignments.
3. Only `in_progress` consumes the worker's active slot: one per subscriber per
   board, or one per personal session. Assigned pending work is planned backlog,
   not active load. Draft, blocked and review-pending work cannot be claimed.
4. The worker keeps ownership through normal review corrections and reports
   shared handoffs to the Orchestrator by default. Direct worker coordination
   requires an explicit Operator/orchestrator exception. Request new assignments
   from the Operator or Orchestrator. A normal reassign resets pending/in-progress work to pending;
   changing an active owner via PATCH also resets execution. Reassignment does
   not reopen terminal results or replace an immutable review candidate.
   Keep ordinary corrections on the current task, owner, branch/worktree, and
   prerequisite chain. If a correction changes scope, owner, prerequisite, or
   acceptance input, tell the Orchestrator the exact decision needed instead of
   creating a duplicate shared task. A useful handoff includes the task ID,
   status, command/result, tested revision, and artifact identity when applicable.
5. Complete with a truthful outcome and evidence. A rejected completion request
   leaves the task unfinished; it is not a recorded failure. Use `current` and
   `detail` to inspect the actual state before attempting recovery. Carry the
   assigned outcome across turns and corrections: a smaller slice is progress,
   not proof that the whole task is complete. Follow the latest explicit
   Operator/orchestrator amendment, reread current task detail and artifacts,
   and take the next safe authorized action when available. Report success only
   after checking the assigned requirements against current evidence; otherwise
   report the limitation or failure honestly. A wait needs a specific current
   condition and next action; an observation timeout does not prove that work
   stopped and must not trigger a duplicate restart.

### Versioned task amendments

Planner-authored body or task-specific instruction corrections use
`PATCH /api/board/{project}/tasks/{id}/amend` with `base_revision`, a reason, and
replacement fields. The append-only history preserves original text and the
effective revision. A stale revision returns a conflict; reread `detail` before
acting. Completion and review of an amended task require the expected revision.
Dependency, required-output, owner, and working-mode changes keep their existing
mechanisms; material changes after work starts should use a linked task. Claim,
current, or another revision-bearing action acknowledges an amendment—there is no
mandatory ack message or new lifecycle state. Terminal and review-pending records
remain immutable, and first-claim working-mode snapshots are never rewritten.

```mermaid
stateDiagram-v2
    [*] --> draft: create draft
    [*] --> pending: create with prerequisites satisfied
    [*] --> blocked: create with unmet prerequisites
    draft --> pending: publish, ready
    draft --> blocked: publish, not ready
    blocked --> pending: all prerequisites satisfied
    pending --> in_progress: atomic claim
    in_progress --> pending: authorized reassignment
    in_progress --> review_pending: submit evidence, then reviewer releases slot
    pending --> completed: accepted result with prerequisites satisfied
    in_progress --> completed: accepted result
    review_pending --> completed: reviewer accepts final result
    draft --> skipped: cancel
    blocked --> skipped: cancel
    pending --> skipped: cancel
    in_progress --> skipped: cancel
    review_pending --> skipped: cancel
```

`completed` stores either `workflow.outcome: success` or `failed`; `skipped`
stores `cancelled`. Terminal results are immutable. The diagram separates slot
release from result acceptance: `review_pending` is neither success nor failure.
The API also permits completing ready pending work without a prior claim; use
claims when execution ownership and input snapshots matter.

The planning API checks the active registration on the target board (registered
Orchestrator title or the existing persisted orchestrator `can_peek` flag), or
the dashboard's reserved Operator identity. Worker task-body role assertions
are ignored. `subscriber_id` identifies the caller; `created_by` is a legacy
creation alias and must match when both are supplied. Assignment PATCHes also
need the actor. A request with an agent's session token acts only as that session's member:
another subscriber, the Operator or another board is refused (403
`identity_mismatch`). The Operator is the dashboard or the signed command line.
Strict local auth is on by default, so a request without a token needs another
credential; with it off, a token-less local caller is trusted (see
[auth.md](auth.md)). These planning permissions do not automatically grant
all other review operations; see the reviewer requirements below.

For a single bounded fix, no multi-stage workflow is required:

```sh
# Operator or Orchestrator creates the assignment; use the returned task ID.
coral-board task add "Correct the export filename" --assignee "Developer" \
  --body "Fix the filename and verify the exported file opens."

# Developer, in their own session; suppose the returned ID was 100.
coral-board task claim 100
coral-board task detail 100
# Perform the work and verification, then record the result.
coral-board task complete 100 --message "Filename corrected; exported file opens"
```

If verification requires another owner or an immutable published input, ask the
planner for a dependent task instead. An illustrative Build/Test/Release chain
appears below; it does not replace simpler assignments.

## Candidate review without holding execution capacity

For an implementation that is ready for review but not accepted, the assigned
worker (or registered reviewer) can record a candidate on an in-progress task:

```sh
coral-board task submit-review 101 --reason "Awaiting independent review" \
  --message "Candidate ready; Tests: go test ./... pass" --outcome success \
  --artifacts build-artifacts.json
```

*(Include a test-result line in `--message`, or pass `--no-tests "reason"` when no tests apply.)*

The candidate is stored in `workflow.completion_review`, including its
submitter, timestamp, proposed outcome, reason and artifact manifest. On a team
with an Orchestrator, `submit-review` transitions the task directly to
`review_pending` and frees the author's active slot immediately so they can
claim other eligible work; it does **not** finish the task or satisfy downstream
dependencies. If the submission never reached Coral, it is not stored; external
rejection causes are not inferred.

*(Legacy pre-v1.4.56 tasks only: if an older in-progress task still holds a
candidate without having moved to `review_pending`, a registered reviewer on
that board — Orchestrator title or `can_peek` privilege — can release its slot
with `coral-board task release-review 101 --reason "..."`. A bare Operator
identity does not bypass that registered-reviewer requirement.)*

The reviewer finishes with the ordinary command when review is actually done:

```sh
coral-board task complete 101 --message "Reviewed candidate accepted" \
  --outcome success --artifacts build-artifacts.json
```

Once a candidate exists, final completion requires a registered reviewer, even
before slot release. The final manifest must be supplied explicitly; candidate
artifacts are not automatically promoted. Required outputs and dependency
checks still apply. Failed review may finish with `--outcome failed` and a
diagnostic artifact. Request a new retry from the planner when another attempt
is needed; the original candidate and result remain auditable. Do not cancel
and recreate tasks merely to clear ordinary review corrections.

These candidate/release commands are board CLI operations. The personal CLI
currently has no equivalent submit-review/release-review commands; do not assume
that sharing a lifecycle engine makes every command interchangeable.

## Continue after approval

By default, when every reviewer approves a task, Coral completes it. A task
planned as work, then review, then more steps (push, stack, release the
change) can say that approval means "continue" instead:

```sh
coral-board task add "Fix the parser, then push" --assignee "Backend Dev" \
  --after-review continue --goal 12
coral-board task amend 101 --revision 3 --reason "push after review" \
  --after-review continue        # or --after-review done to go back to the default
```

When the last reviewer approves such a task, it goes back to its owner as
`in_progress` instead of completing. The round stays `approved` (with
`continued: true`), so its approvers and the digests of the patches they
approved are kept; like any task, it reaches the merge queue only once it is
completed. The owner and the orchestrator get a notice, and
`task approve` prints "it continues after review". The owner does the remaining
steps and finishes with `coral-board task complete <id>`, or with
`task submit-review` when those steps need their own review.

`continue` is used once: the approval that continues the task clears it, so a
later review round completes the task as usual. Set or change it before the
task is in review (an amend refuses a task in review). `done`, the default,
keeps today's behaviour.

## Notifications and waiting

Creation/assignment can produce a task-available nudge; a busy worker's new
assignment notice is deferred. Completion/cancellation can make dependent work
ready, with readiness persisted before notification. Terminal delivery is best
effort and does not reserve tasks or establish a result. Another worker may
claim unassigned work first; inspect task state after a claim rejection.

Unread board nudges, task-ready messages and wait resolutions are separate
signals. Notification deduplication tracks recipient sessions, so same-role
agents on different boards do not share reminder state. Mentions generally
batch unread messages; `all` receive mode can nudge for a growing unread batch.
Still-unread messages receive a reminder after 15 minutes. A notice already
queued before a read can be stale; a repeated notice is not a second task result.

For a dependency or teammate response, register a wait and stop the turn:

```sh
coral-board wait --task 102
# Or wait for a named teammate:
coral-board wait --from "QA"
```

Read the board after a notification rather than polling in a loop. Readiness
recovery on server startup can restore eligible blocked work and queued notices;
it does not manufacture missing artifacts or change a failed outcome to success.

## Build → Test → Release

The orchestrator creates each task and substitutes the returned IDs in the following commands:

```sh
coral-board task add "Build release candidate" --assignee "Developer" \
  --workflow "Ship candidate" --stage Build --outputs build \
  --body "Implement the agreed change and produce a versioned build." \
  --workflow-instructions "Use the repository's documented build command. Publish the exact Git revision and artifact digest."

# Suppose Build returned task #101.
coral-board task add "Verify candidate" --assignee "QA" \
  --workflow "Ship candidate" --stage Test --outputs test_report \
  --body "Test the exact build provided by task #101. Record the commands, result and tested revision." \
  --blocked-by '[{"task_id":101,"condition":"success","required_artifacts":["build"]}]'

# Suppose Test returned task #102. Release consumes both records.
coral-board task add "Release verified candidate" --assignee "Release Engineer" \
  --workflow "Ship candidate" --stage Release --outputs release_receipt \
  --body "Release the verified build after required operator approval. Check that test evidence identifies the same revision. Publish the release URL and version." \
  --blocked-by '[{"task_id":101,"required_artifacts":["build"]},{"task_id":102,"required_artifacts":["test_report"]}]'
```

Agents can use `coral-board task claim 101` to select a specific available task,
or `task claim` to take the next task. Blocked tasks and tasks assigned to another
agent cannot be claimed. One agent may hold one active task per board. A second claim (bare or by number) is refused with **409** naming the task in progress, and moves nothing; reassigning an in-progress task to an agent that holds one, or unparking one whose owner took another, puts it back to pending. To set one aside, park it (`task park`), wait on a member (`task wait-on`), submit it for review, or ask the Orchestrator to release it.

## Before you post a Go patch

Run `tools/check-patch.sh` first, from anywhere in the checkout, after you commit
your work (its scan reads the commits in `origin/main..HEAD`). It runs every check
DevOps's pre-push gate runs, so a census or route-query drift failure shows up for
you instead of at the gate, and prints one `PASS`/`FAIL` line per step, exiting
non-zero if any failed:

```sh
tools/check-patch.sh
```

The steps, each on the whole module so the cross-package censuses and the
route-query drift test actually run:

- `gofmt -l` (any output fails);
- `go vet` on both tag sets (default and `dev fts5`) and once for Windows
  (`GOOS=windows`, `-tags fts5`, CGO off), as the Windows CI vets it;
- `go test -count=1 -timeout 30m ./...` on both tag sets (the routes package alone can take about 10 minutes on a busy machine) — the whole module runs, so the
  `safego` goroutine census and the `pkg/tunnel` route-query drift test (both
  outside the package you touched) run too; each gets its own short `TMPDIR`;
- `npm run test:cloud` in `tests/frontend` — the frontend node checks, lints and
  censuses; a Go-only patch can still break them (they read the `pkg/frontend`
  sources). It fails with a hint if `tests/frontend/node_modules` is missing
  (`npm ci` there), never skips silently;
- the route-query allowlist regenerator (`tools/gen_route_queries.py`), compared
  to the committed table with `git diff` — a handler that reads a new query
  parameter must regenerate `pkg/tunnel/routes_query.go`;
- (dashboard work, before you submit it) `node tests/frontend/start_bytes_delta.mjs` prints app.js and start-CSS gzip bytes for your tree against its merge-base and exits 1 when either grew: the start
  path stays net zero, which the ceiling test alone does not hold;
- a scan of `origin/main..HEAD` for the operator's personal data and binaries (the
  same `scan_patch` the landing uses), invisible characters in added lines, and
  every commit's author/committer identity (each must be a role address).

On a failure it shows the lines that matter (for a test run, the `--- FAIL` and
`_test.go:line:` lines) and keeps the full logs, naming the folder. Fix every
`FAIL` before posting. Every role runs this; it is the cheapest way to keep a patch
from bouncing at the gate.

## Submit outputs

**Required outputs in one flag.** `--output "<name>=<kind>:<value>"`, repeatable, gives an
output without a manifest. The name is the task's required output name, exactly as
`task detail` and `task current` show it, with the command that completes the task. A name that is
not exactly one of them is refused, never renamed (`fix-commit.txt` is not the output `fix commit`);
the refusal is one line that names what the task needs and the command to run:
`Unknown output "reprot": required output "report" is missing. This task needs: report. Run: coral-board task complete 25 --output report=<value>`.

- `commit:<sha or branch>`: a commit, or a branch's tip, in the repository of the folder you run
  it in. Coral checks that it exists and records its full id (and the branch). A branch name is
  resolved to its tip when you run the command. If the commit is the repository's first commit,
  the command warns (it still completes): that is usually `git rev-parse HEAD` run on `main`.
- `file:<path>`: the file is uploaded as a Coral artifact linked to the task (from an agent
  session), and its `coral://artifacts/<digest>` link is recorded. A `coral://artifacts/<digest>`
  link you already have is recorded as it is.
- `text:<words>`: the words are the output's content.

```sh
coral-board task complete 3 --output 'feat/multi-currency branch with feature and tests=commit:4f2a9c1e07' --message "Feature and tests pass"
```

`task list` (under the table), `task current` and the assignment notice name a task's required outputs by exact name.
`task detail` of an open task that asks for required outputs prints this command with the
task's names filled in. A completion refused for a missing or misnamed output prints it too,
keeping the values you gave (also under a near name), so it is ready to run. `--output` and
`--artifacts` can be used together; a name in both is refused.

**A manifest is the second way**, for when `--output` does not fit (several URIs, a digest). The simpler
way is `--output` above, and `task detail` prints both for the task you hold: the `--output` command, then
a manifest with the task's own output names, ready to fill, and the line that passes it. A row's `name` is the
output's exact name, never a file name (`fix-commit.txt`) and never the manifest's own name (`manifest.json`);
the manifest is a JSON list of rows, not one object keyed by name:

```json
[{"name":"fix commit","revision":"<full commit id>"},{"name":"test report","content":"<text>"}]
```

```sh
coral-board task complete 3 --artifacts outputs.json --message "Fix and report"
```

Save a JSON artifact manifest, for example `build-artifacts.json`:

```json
[
  {
    "name": "build",
    "uri": "https://artifacts.example/releases/candidate-42.tar.gz",
    "media_type": "application/gzip",
    "revision": "full-git-commit-or-tree-id",
    "digest": "sha256:artifact-content-digest"
  }
]
```

```sh
coral-board task complete 101 --message "Candidate built" --artifacts build-artifacts.json
coral-board task current
coral-board task detail 101
```

Each artifact needs a unique name and either a durable `uri` or inline `content`.
The manifest is read leniently: a single object is a list of one, the API body shape
`{"artifacts": [...]}` is read as its list, Windows line ends
and a line break inside a string are read as the text they mean, and an error names
the artifact and the field that is wrong (with the field a common slip meant, such as
`url` for `uri`). A `uri` that is a local file is refused with the `--output` that uploads it.
Local checkout paths, `/tmp` files, and `file://` links are not artifacts: users
and downstream agents cannot reach another agent's filesystem. Put small reports
in `content`, or publish large files to durable storage and include its URL.

Coral also provides durable local storage for agent-produced files:

```sh
result=$(coral-agent artifact upload report.md)
# Copy the returned `uri` (coral://artifacts/<hex>) into the task manifest.
```

The upload endpoint is `POST /api/agent/artifacts?session_id=...` with the file
bytes as the body and `X-Artifact-Name` plus optional `X-Artifact-Media-Type`
headers. Coral returns a digest, a `coral://` URI, and a browser URL. Retrieve
the artifact with `GET /api/artifacts/<hex>`. Uploads are limited to 64 MiB;
the content is immutable and addressed by its SHA-256 digest.
**Show files as `coral://` links, never bare local paths.** Whenever an agent shows the
user a file (an image, screenshot, log or review artifact), it uploads it with
`coral-agent artifact upload <file>` and gives the returned `coral://artifacts/<hex>`
link; users often view Coral through Coral Hub, where a local path does not open.
**Publish or share means Coral-visible by default.** When a user asks an agent to
"publish", "share", or "put it up as an artifact", the default is the local path
above: write the file in the repository, upload it with
`coral-agent artifact upload <file>`, and attach the returned
`coral://artifacts/<hex>` URI to the task result. It then appears in Coral's
Artifacts and Team Artifacts views. Interactive content is published as a Coral UI panel
(see [Agent UI](agent-ui.md)). External cloud publishing (for example a hosted
claude.ai artifact) happens only when the user explicitly asks for it. An
external URL can still be cited as a reference, but it is not Coral-managed:
Coral does not host or manage its content (a task result that references one is still listed and can be previewed or opened). With no task, upload the file and give the
user the `coral://artifacts/<hex>` URI (browser URL `/api/artifacts/<hex>`);
the upload is listed in the agent's Artifacts view and, for a team agent, in Team Artifacts.

In Coral chat and task details, the returned `coral://` URI opens in the Files
preview panel; users do not need filesystem access to the agent's checkout.
Small reports can use `content`; large logs/builds should use durable external
storage. Coral stores the manifest and inline text in the board database; it
does not upload files referenced by a URI, fetch them, execute tests, or verify
the supplied revision/digest. Evidence is agent-reported. Use trusted verification
steps before releasing.

Limits: 32 artifacts per completion, 32 required output names per task and
32 required artifact names per dependency, 64 KiB of inline content per artifact,
4 KiB per URI, and 128 UTF-8 bytes per artifact name. Required output names must
be present before a successful completion is accepted. Failure reports may omit
successful-stage outputs and instead include diagnostic artifacts.

```sh
coral-board task complete 102 --outcome failed --message "Regression found" --artifacts failure-report.json
```

For authorized shared planning or personal planning, create tasks with workflow/stage names, required output names,
dependency conditions, and additional workflow instructions. Complete a task with
an outcome and a named artifact, or attach a JSON manifest for multiple outputs.
Task details show instructions, dependency conditions, inputs, and results.

## Dependency conditions

- `success` (default): prerequisite finished successfully and required artifacts exist.
- `failure`: prerequisite finished with `outcome: failed` and required artifacts exist.
- `termination`: prerequisite succeeded, failed, or was cancelled; any required artifacts must still exist.

All dependencies must be satisfied. For branching alternatives, create separate
tasks with the corresponding conditions. Short forms `--blocked-by 101,102`,
`--blocked-by "101 102"`, `--blocked-by "#101 #102"` and `--blocked-by '[101,102]'`
mean success dependencies; `--blocked-by` (IDs or JSON rule objects) as well as
`--outputs`, `--reviewers`, and `--notify` can be repeated on `task add` to merge
values in order with duplicates dropped. `task add` checks every option before it creates
anything: a bad value, or a word too many (an unquoted title), creates nothing. Conditions can reference another local board with
`board_id`; they do not span remote Coral installations.

Cancellation does **not** satisfy success dependencies, including old shorthand
dependencies. A branch whose condition cannot become true stays blocked so the
operator can inspect, rewire, or cancel it. Completion/failure remains represented
by task status `completed` plus `workflow.outcome` (`success` or `failed`);
cancellation uses existing status `skipped` and outcome `cancelled`.
When cancellation leaves a non-`termination` downstream dependency unsatisfied,
Coral posts a `[Task #N stalled]` notice addressed to the Orchestrator. The notice
names the cancelled prerequisite and tells the Orchestrator to update or rewire
the downstream task; Coral does not silently rewrite that dependency.

## Obsolete work and explicit queue cleanup

An older task is not automatically superseded by a newer assignment, similar
title, integration commit, or board message. Claim eligibility comes from stored
status, assignment, and satisfied dependencies. If two ready tasks have the same
owner and priority, a generic claim returns the older task even when a notice
names the newer one; use the notice's explicit `task claim ID` command.

When work is already covered by accepted integration, ask the Operator or
Orchestrator to inspect the older task and its unstarted dependents. They should
record the accepted replacement/evidence, cancel truly redundant work, and
explicitly rewire success-dependent tasks to the accepted result where appropriate.
Cancellation is not successful completion and does not satisfy success dependencies.
If the obsolete task was already claimed, resolve that active slot before claiming
another task. Do not silently complete duplicate work or bypass prerequisite checks.

`retry_of` explicitly relates a new attempt to a **finished** predecessor; the
predecessor is already unclaimable. It is not a way to supersede pending work.
Sibling retries remain separate attempts; neither automatically retires the other.
There is no separate machine-readable “integrated” or “superseded” task status.

## Is "done" verified?

A completed task with outcome `success` has a `verification` object on task detail and in the task lists: `state` is
`verified` (someone other than the agent confirmed it: a reviewer other than the author approved it through the review flow,
or its completion gates all passed for the accepted candidate revision and include a `registered_check`, which the server runs
itself), `evidence` (no independent check, but it has artifacts, or its `report`, `test_evidence` or `landed_revision` gates
passed: the worker's own artifacts decide those, so they attest and do not verify; `by` names them, for example `gate:report`)
or `unverified`; `by` names the approving reviewers and `gate:registered_check`; `at` is when. The server computes it from the
review and gate records: you cannot set it, the author approving their own work never counts, and nothing is blocked by it.
`GET /api/board/tasks` can filter by it (`verification=verified|evidence|unverified`) and return it as a field; the
contract is in board.md (Task query).

## Retries and evidence history

Terminal results cannot be overwritten or reopened. Create a new task with
`--retry-of 101`, then explicitly update unstarted downstream dependencies to the
new task. Use the dashboard dependency editor or PATCH the task's `blocked_by`.
Existing dependency conditions/artifact requirements are preserved for retained
dependencies in the dashboard; newly selected prerequisites default to success.
Dependencies cannot be edited while a task is in progress; terminal and
review-pending tasks cannot be edited. Reassignment can reset an active task to
pending, but do not use that to substitute inputs for work already reviewed. A new build must not
silently replace the build referenced by an old test or release.

`--parent ID` groups tasks under an existing task on the same board. It is a
grouping reference, not an automatic dependency or aggregate completion rule;
declare prerequisites explicitly. `--workflow` is a descriptive grouping name.

## API

`POST /api/board/{board}/tasks` accepts `workflow` with `name`, `stage`,
`instructions`, `required_outputs`, `parent_task_id`, and `retry_of`. Coral always
prepends its default instructions and ignores caller-supplied results/inputs.
`blocked_by` accepts task IDs or objects with `task_id`, optional `board_id`,
`condition`, and `required_artifacts`. Dependency depth is limited to 32 through
the HTTP API; cycles and duplicate prerequisites are rejected.

`POST /api/board/{board}/tasks/claim` accepts optional `task_id` along with
`subscriber_id`. `GET /api/board/{board}/tasks/{id}` reads any task and its evidence.
`POST /api/board/{board}/tasks/{id}/complete` accepts `subscriber_id`, optional
`message`, `outcome` (`success` by default or `failed`), and an `artifacts` array.
Completion and artifacts commit atomically. Claim records upstream task IDs,
outcomes, and artifacts; completed tasks retain those input records.

Downstream readiness commits in the same transaction as completion or
cancellation. Terminal notifications are best effort and do not control whether
a task can be claimed. On startup, Coral repairs eligible tasks left blocked by
older versions and processes queued readiness notifications.

## Integration coverage

From the repository root, run `bash tests/stress/run_agent_tasks.sh`. The harness
builds an isolated server and real CLIs, launches two `mock-agent` processes,
and drives their task commands without model calls. It covers solo tasks plus
Build → Test → Release hand-offs, terminal notifications, required artifacts,
default instructions, failed/cancelled dependencies, explicit retries, and
concurrent completion submissions with immutable results. It also tests worker
planning denial and runs repeated concurrent candidate submission, slot release,
claim and final completion checks. `CORAL_REVIEW_STRESS_ROUNDS` controls these
review rounds (default 8, minimum 2); each run uses concurrent boards. The same command also
runs the API regressions for atomic readiness, abrupt restart recovery, legacy
blocked-task repair, and the 32/33-artifact boundary. These checks use a second
isolated server so restarting it does not disrupt the live mock agents.

Requires Go, tmux, curl, Python 3 and lsof. Override the default test port with
`CORAL_TEST_PORT=18474`; an occupied port causes the harness to stop. Failed runs
retain their temporary data and server log; `KEEP_TEST_DATA=1` retains successful
runs too. Mock sessions and the test server are cleaned up on exit.

Immediate readiness, restart recovery, required-artifact limits and concurrent
completion review are covered by the Go tests in `coral-go/internal/board`.

## Why a completed prerequisite can still block a task

Readiness requires both the dependency condition and every named artifact. A
successful task that publishes `diagnostic` and `verification` does not satisfy
a dependency requiring `candidate` and `verification`. Refreshing the queue
cannot supply the missing evidence.

Dependency responses include `satisfied`, upstream `outcome`, `missing_artifacts`,
and `blocked_reason`. A claim with no available work includes up to 20
`blocked_tasks` for the caller (or unassigned tasks), with IDs, titles and readable
reasons; both task CLIs print them. Explicit blocked-task claims also include the
explanation. The dashboard marks unmet dependencies even if the upstream task
shows completed. These diagnostics do not change task state or bypass checks.

If the artifact name in the dependency is wrong, explicitly correct the
unstarted downstream task's dependency. If evidence really is missing, create a
new producer task and rewire the unstarted consumer to that result. Completed
artifacts remain immutable. Do not remove dependencies merely to force a claim.

When an upstream task declares `required_outputs`, Coral validates dependency
creation and edits against that contract. Requiring an undeclared output is
rejected before the consumer is created or changed. Legacy producers with no
declared output contract remain accepted for compatibility and are checked
against their actual immutable artifacts at readiness time.
