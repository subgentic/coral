# Recover a task awaiting completion review

A completion candidate is evidence, not an accepted task result. If completion
needs review, preserve the candidate explicitly:

```sh
coral-board task submit-review TASK_ID --reason "Completion needs review" \
  --message "Candidate built; Tests: go test ./... pass" --outcome success \
  --artifacts candidate-manifest.json
```

*(Include your commit SHA, summary, and test-result line in `--message` — use `--message -` to read from stdin or `--message-file <path>` for multi-line notes with backticks — or pass `--no-tests "reason"` when no tests apply. Do not post a separate duplicate board summary after submitting; Coral includes your summary in the `[Task #N in review]` notice and `task detail`. The same `--message -` / `--message-file <path>` flags work on `coral-board task complete`.)*

The current owner or an active registered orchestrator can submit an in-progress
task for review. Use named artifacts with inline content or durable URIs and
exact revisions/digests. On a team with an orchestrator, `submit-review`
transitions the task immediately to `review_pending` (shown in the dashboard as
**Submitted for review · not accepted yet** / **Open · Review pending**), keeps
its owner, claim history, and candidate, and frees the worker's active slot at
once so independent tasks are claimable. Success, failure, and termination
dependencies remain unsatisfied; submitting does not fire completion waits or
record an accepted outcome.

*(Legacy pre-v1.4.56 tasks only: if an older in-progress task still holds a
candidate without having moved to `review_pending`, an active registered
orchestrator can release its slot with
`coral-board task release-review TASK_ID --reason "..."`.)*

After actual review, the orchestrator uses the ordinary `task complete` command
with the accepted outcome, message, and artifacts. Required outputs and
prerequisites still apply. A failed or cancelled result does not satisfy success
dependencies. The original candidate remains visible alongside the final result.
There is no automatic acceptance, inferred QA approval, or retry of rejected
commands through another endpoint.

If an external safety review prevents a command from executing, Coral cannot
know that rejection occurred or recover evidence it never received. These
commands must themselves be permitted and reach Coral. A reported rejection is
recorded as the submitter's reason, not as a verified external review decision.
An independently passed QA result can be included as evidence; it never silently
completes the implementation task.

The recovery commands apply to team board tasks. Personal tasks use the same
lifecycle engine and preserve review state in their dashboard projection; they
do not currently expose these board recovery commands through `coral-agent`.
Reviewer checks follow the local board API's subscriber identity model: an active
registered Orchestrator role or `can_peek` privilege is required. This is not a
new network authentication mechanism.
