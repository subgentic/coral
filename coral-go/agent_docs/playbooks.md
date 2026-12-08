# Playbooks and intake (draft)

A **playbook** is one short file that says how a team handles a kind of ask: which asks it takes, which team starts, and, in later versions, how that team's tasks are ruled and what happens at the close-out. An **ask** is posted to Coral with one plain form; if a playbook takes it, Coral starts the team, opens a goal for the ask and briefs the Orchestrator. This is the first slice (goal #382): the intake and the team start. The task rules `reviewers` and `evidence` apply at `warn` (a miss is recorded) or `require` (the move is refused until it is met), and the Operator can waive one rule on one task; the close-out of an ask (summary, callback, sleep) applies when its goal closes (third slice); `close_out` in the file is still read and not used.

## The team a playbook starts

`team.template` names the team: any built-in template (`coding-team`, `consumer-research`, `dungeon-master`, `overnight-run`, `builder-and-reviewer`, `bug-sweep`, `docs-and-tests-catch-up`, `research-and-write-up`: the New team dialog's own list) or a template you saved on this computer. Write the template's name or its slug (`Bug sweep` and `bug-sweep` are the same). A saved template wins over a built-in one of the same name, as it does in the dialog's picker. A name Coral does not have makes the file invalid, and the problem lists the names it does have.

- The member named `Orchestrator` (else the first member) gets the ask's brief and is led by the team-leading prompt below; the other members are as the template has them.
- A built-in member has the dashboard's shipped capabilities (`file_read`, `file_write`, `shell`, `web_access`, `agent_spawn`), and the Coding Team's developer roles (Lead Developer, DevOps Engineer, Frontend Dev, Backend Dev) also have `git_write`, so they can commit and push; a saved member has the capabilities it was saved with.
- A saved member's **flags and hooks are not carried**: a playbook cannot choose a command line or a hook, so a permission-skipping flag saved for the dialog is not applied to a team an ask started.
- The team always works in the task queue, because the task rules need tasks.
- **The Orchestrator leads the team on its own.** A team a playbook starts is marked as led by its Orchestrator, and that Orchestrator gets Coral's team-leading prompt instead of the one written for working with you. It starts from the brief and the team's goal, breaks the work down and assigns it without waiting for you to approve a plan, comes to you (in Needs you) only when it is blocked or when the playbook's rules ask for your sign-off, and closes the goal itself when every task is done and the task rules have passed, so the close-out, the callback and the sleep run. A team you start by hand keeps the usual prompt (it talks the plan over with you first). A default Orchestrator prompt you set in Settings wins over both, for either kind of team; each member's own prompt in a template is kept either way. The mark is stored with the team, so a restart or a wake of its Orchestrator builds the same prompt.

## Where a playbook lives

- `<repository>/.coral/playbooks/<name>.yaml`, in the folder of any team on this computer (a team that works in a worktree is the same repository as its source, so it is not read twice); or
- `<Coral data folder>/playbooks/<name>.yaml`, for a playbook that belongs to this Coral and not to one repository. It must say `team.dir`.

The file's `name` must be its file name. A file is at most 64 KB and a folder is read to 50 playbooks. Links are not followed. Each request reads the files again, so an edit applies to the next ask; each ask records the file's hash.

```yaml
# .coral/playbooks/feature.yaml
name: feature
intake: { source: linear, match: { label: agent-ready } }
team:
  template: coding-team          # a built-in template or one you saved: see "The team a playbook starts"
  brief: "Build {{title}}. Acceptance: {{text}}"
  # dir: /absolute/folder        # default: the repository that holds the file (required for a file in the data folder)
  # agent_type: claude           # default: Coral's usual
tasks:
  move:
    review:   { reviewers: 2 }          # applied, at warn
    evidence: [pull_request, commit]   # applied, at warn
close_out:  { ... }              # read, not applied yet
```

- **intake.source** (optional) is the word the ask's `source` must equal, case ignored.
- **intake.match** has `severity`, `label` (or `labels`) and `source`. Each takes one value or a list; a list is met by any one value; every field named must be met. **intake.any: true** takes every ask (it cannot also name a source or a match). A playbook needs a source, a match or `any: true`.
- The first playbook that takes the ask wins (Coral's own folder first, then each repository in path order, then file name order). No match starts nothing.
- **team.brief** may use `{{id}}`, `{{title}}`, `{{text}}`, `{{source}}`, `{{severity}}` and `{{link}}`. Each is replaced by the ask's value as a quoted string on one line (at most 300 characters), never as bare text. Any other `{{word}}` makes the file invalid.
- `team.models` is a model per member, `team.models: { Fixer: claude-sonnet-4-5 }`; a member the template does not have is a note, never an error. `team.capabilities` narrows what a member may do: `team.capabilities: { Fixer: { deny: [shell] } }`, or a smaller `allow` list. The names are `file_read`, `file_write`, `shell` (`shell:go test *` for one command), `web_access`, `git_write`, `agent_spawn` and `notebook`. A playbook in a repository may only remove capabilities: one that adds a capability the template does not give is not loaded, and says which member and capability. A playbook in Coral's own playbooks folder (the Operator's) may add.
- `team.workers` is the team's roles: the workers its Orchestrator may start for a task (`coral-board worker launch`). A template can carry roles (a saved template's `workers`); a playbook without `team.workers` starts the team with the template's. With it, the list replaces the template's: an entry is a role's name (the template's role of that name; one the template has no role of is a note and left out) or a role defined in the file (`name`, `role`, `purpose`, `agent_type`, `model`, `instructions`, `allow`, `deny`; no folder, permission mode or skills: a playbook cannot choose where a role runs or what it skips asking about). A role defined in a repository's playbook may not allow more than the template's members are given. The roles are on the team's board before its first agent starts, so the Orchestrator's first prompt lists them; a role that is not valid is left out and logged. A team that has roles starts with `roles_only` on (a board setting the Operator can change): its Orchestrator starts only those roles, with `coral-board worker launch`, and an ad-hoc `coral-agent launch` is refused with `team_roles_only`. The Operator's and the dashboard's launches are never held. A role with no folder of its own works in the team's.
- `team.reuse`, `tasks` and `close_out` are accepted and ignored, and the answer to an ask lists them under `notes`.
- A file that is not valid says why (`playbook_problems` in the answer) and starts nothing; the other files still load.

## Posting an ask

```bash
curl -X POST http://localhost:8420/api/intake \
  -H "Authorization: Bearer $(coral api-key)" -H "Content-Type: application/json" \
  -d '{"source":"linear","id":"ENG-42","title":"Add a CSV export","text":"Acceptance: a button","labels":["agent-ready"],"link":"https://example.com/ENG-42"}'
```

| Field | Rule |
|---|---|
| `source` | required: a short word (letters, digits, `- _ .`), at most 40; lower-cased |
| `title` | required: one line, at most 200 characters |
| `text` (or `body`) | the ask's text, at most 16000 characters |
| `id` | the source's own id, at most 100. The same `source` and `id` posted again returns the first answer (`duplicate: true`) and starts nothing |
| `labels` / `label`, `severity` | what a playbook matches on; at most 20 labels of 60 characters |
| `link` | an http or https address |
| `callback_url` | an http or https address with no user name or password. Stored; **not called yet** (the report-back, slice 1c, uses it) |

Any other field is refused. The answer to a start (201) has `intake_id`, `team` (and `board_id`), `goal_id`, `playbook`, `playbook_hash`, and `notes` or `playbook_problems` when there are any. A refused ask says which field (`invalid_ask`, with `field`), a body over 64 KB is 413, no playbook is 422 `no_playbook`, and too many asks is 429 with `Retry-After`.

**A first ask on a fresh install (409).** An ask posted as the Operator (the dashboard's own session, not an API key) on an install whose Operator has not yet read the first-launch notice is answered `409 launch_disclosure_required` with the notice (`disclosure`), and nothing is started or recorded, so the same ask can be posted again. A bridge app that posts as the Operator should show the notice's `text` to the person (`GET /api/launch-disclosure`), send `POST /api/launch-disclosure/ack {"id": <the notice's id>}` only after they have read it, then post the ask again. Only the Operator can acknowledge (an agent's token is refused). An ask posted with an API key is not held by the notice.

## What starts

A new board named from the playbook and the ask's id (`feature-eng-42`), with the Coding Team (Orchestrator, Lead Developer, QA Engineer, DevOps Engineer, Frontend Dev, Backend Dev, Security Reviewer) in the Task queue working mode, in the playbook's folder. A **goal** is opened with the ask's title; its outcome is the brief. The goal, the board's require-a-goal setting, the ask's task rules and the "Coral" note that names the playbook are all made before the first member starts, so an Orchestrator that runs `coral-board goal list` or adds a task at once finds them. If the team then fails to start, its board, goal and intake are taken back (the answer says `goal_dropped: true`) and the same ask can be posted again. The Orchestrator's prompt carries the brief; the other members wait for it. As for any team launch, Coral does not trust a folder it has not been told to: the dashboard's trust question is unchanged.

## Task rules: warn, require, off

`tasks.move.review.reviewers: N` and `tasks.move.evidence: [pull_request, commit]` apply to the tasks of the goal a playbook started. Each rule has a **level**: `warn`, `require` or `off`. `tasks.level` is the level of every rule (default `warn`); `tasks.move.review.level` and `tasks.move.evidence_level` set the reviewers rule or the evidence rules on their own. An evidence entry can carry its own level: `- { kind: pull_request, level: require }` (so "PR required, commit warn"); an entry that names none takes `tasks.move.evidence_level`, then `tasks.level`.

```yaml
tasks:
  level: warn                        # the default for every rule
  move:
    review:   { reviewers: 2, level: require }   # this rule refuses
    evidence: [pull_request, commit]             # this one still warns
    # evidence_level: require
```

- **reviewers**: at least N distinct reviewers approved the newest approved round, and that approval covers the head (a patch attached after the approval means the approvals were of other bytes, so none count). The author never counts; one reviewer twice counts once.
- **pull_request**: a pull request link is recorded on the task (a pull-request row, a link or text in its rows, or a pull-request link in the completion message). **commit**: a commit is recorded (the candidate revision, the submitted head, or a patch or landed-commit row with a revision).

### The same rules as `workflow:` steps

`workflow:` is the same rules written as a list of steps, each one a few primitives (a playbook has `tasks:` or `workflow:`, not both). A step guards an event, written `<object>.<event>` (`task.create`, `task.submit_review`, `task.complete`, `goal.all_tasks_done`); its `name` is yours and Coral does not read it. `applies_to: { task.scope: shared }` may be written out: a step governs Coral's shared tasks, never an agent's own to-do, and no other scope exists.

```yaml
workflow:
  level: warn                                       # the default level of every step
  steps:
    - { on: task.create, needs: { task.goal: set } }
    - { name: change, on: task.submit_review, level: require, needs: { task.evidence.pull_request: link, task.evidence.commit: sha } }
    - { name: review, on: task.complete, task.approvals: { count: 2 } }
```

Today Coral enforces `needs: task.evidence.pull_request: link` and `task.evidence.commit: sha` (the evidence rules above), `task.approvals: { count: N }` (the reviewers rule) and `task.goal: set` (the board's require-a-goal rule, already on for a team an ask started), each at the step's `level` (else the workflow's). It also enforces three field checks, each at the step's level: `task.body: non_empty` (or `{ min_chars: N }`) and `task.acceptance: present` (the body has an `Acceptance` heading or a `- [ ]` checklist line) on `task.create`, and `task.worktree: recorded` on `task.submit_review` (a worktree was made for the task with `coral-board worker launch NAME --task N --worktree`). At `require` a task made without them is not made (`needs_failed: task.body must be non_empty`) and a submit-review without a worktree is refused (`needs_failed: task.worktree must be recorded`); at `warn` the miss is recorded as a rule warning. The Operator can waive `task.worktree` for one task like any rule. `task.approvals: { count: N, from: [names or roles] }` counts only approvers named in `from`: a member by name, or an agent started from a role of that name (a refused approval says `N distinct approving reviewers from QA Engineer ... were asked for`). `by: [names or roles]` on a `task.submit_review` or `task.complete` step limits who may do that move; at `require` anyone else is refused (`by: only QA Engineer may do task.complete, not Dev`), the Operator always may, and at `warn` it refuses nothing. A `by` on another event is noted and not enforced. The other primitives of the design (`ask: operator.approve`, `on: goal.all_tasks_done` with `do: goal.close`) are read and checked, and Coral notes that each is not enforced yet. An unknown field, check or event is a note too, never a refusal.

**warn.** A rule that is not met never refuses a move: it is recorded as a **rule warning** (task, rule, what is missing) shown on the task (`rule_warnings` in its detail) and on the goal (`rule_warnings` and `rule_warning_count`, the open ones), checked when the task's last reviewer approves and when it completes. A warning closes (`met`) when a later check finds the rule met.

**require.** The server refuses the move and says exactly what is missing and the one next step:

- `submit-review` is refused while an evidence rule is unmet by what the submission carries (its files and links, `--candidate-revision`, `--head`). The reviewers rule cannot be met before a review, so a submit is never held for it.
- `complete` is refused while any require rule is unmet (a failed completion is never held).
- A reviewer's approval that would complete the task with fewer than N distinct reviewers is refused, naming the reviewers missing; the Orchestrator adds one (`task review --to NAME`) and the approvals continue.
- A goal does not close as **done** over a task that missed a require rule nobody waived (dropping a goal is never held back).

`coral-board task current` and `task detail` list the task's rules (`playbook_rules`: rule, level, met, missing or waived) and the one next step.

**Waiving.** The Operator, and only the Operator, can waive one rule on one task with a reason: `coral-board task waive <task> --rule reviewers|evidence:pull_request|evidence:commit --reason "why"` (API: `POST /api/board/{team}/tasks/{id}/waive {"rule","reason"}`). An agent's token, an API key or a script is refused (`owner_only`). The waiver (who, when, why) is kept on the task (`rule_waivers`) and with the ask (the goal's `rule_waivers`, and the close-out summary and callback `waivers`), and the board is told. It is for that task and that rule alone; waiving again changes nothing.

**Levels and a running ask.** The rules, levels included, are kept with the ask as the file said when it came: switching a rule to `require` is a file edit (recorded by the file's hash, as every ask records it) and applies to the asks that come after it; a running ask never changes, so an upgrade or an edit never starts refusing work already under way. A new playbook starts at `warn`. `review tasks`, tasks outside such a goal and a rule at `off` are never checked. A field Coral does not have is refused with its name, so nothing is read and then ignored: an evidence kind it does not know (`pull_requst`), a level that is not `warn`, `require` or `off`, `review.areas`, `review.not_author`, `tasks.create`, `tasks.close`, `close_out.report`. `artifact` and `link` evidence are read and noted, not applied yet.

**A team an ask starts** requires every task to be on a goal (the board's own *require a goal* setting) and a task made with no goal goes on the ask's goal while that goal is open.

A playbook in a repository may set `team.dir` only to a folder inside that repository (`playbook_dir_outside_repo` otherwise); only a file in Coral's own playbooks folder may name any folder. The reply (`playbook_file`) and a note on the new team's board say which file took the ask. Folder paths (`playbook_path`, the files in `playbook_problems`, the folder in a "folder is not there" reply) go only to the dashboard and API-key callers.

## Close-out: summary, callback, sleep

When the goal an ask started closes (done or dropped, by anyone: an agent, the dashboard, the CLI), Coral does three things, each once:

1. **Needs you:** one item, a question to the Operator about the goal ("Ask handled: ..."): the goal and how it closed, the playbook's name and the first 12 characters of its hash (the version that took the ask), how many of the goal's tasks completed (all of them, not only the listed ones), the pull request and commit links the tasks carry, and the open rule warnings. Close it once read.
2. **Callback:** if the ask named a `callback_url`, Coral POSTs the same summary as JSON (`"event": "ask.closed"`, `intake_id`, `ask_id`, `goal`, `tasks`, `playbook_hash`, `tasks_total`, `tasks_done`, `rule_warnings`, `rule_warning_count`, `waivers`). It holds no folder, no secret and no callback address, and its texts are cleaned of terminal control and cut to a length. A try that does not get a 2xx is tried again after 1 min, 5 min, 30 min and 2 h; after the fifth failure it stops and says so on the team's board. The tries are kept, so a restart goes on where it was.
3. **Sleep:** the team is put to sleep by the same path as the Sleep button; nothing is deleted.

The steps are independent: a callback that keeps failing does not hold the team awake. A goal that is reopened and closed again is not closed out twice.

**Signature.** The 201 reply to an ask with a `callback_url` carries `callback_secret` once; no later read returns it, so keep it. Each callback has `X-Coral-Timestamp` (Unix seconds), `X-Coral-Delivery` (the intake id) and `X-Coral-Signature: sha256=<hex>`, the HMAC-SHA256 of `"<timestamp>.<body>"` with the secret. The receiver recomputes it, compares in constant time and refuses an old timestamp.

**Where Coral will call.** `https` only, no user name or password, no proxy. The address Coral connects to is checked after DNS, when it connects: a private, loopback, link-local (the cloud metadata address included), multicast, unspecified or reserved address is refused whatever the name said. A redirect is never followed (it counts as a failed try). 5 s to connect, 10 s in all, at most 4 KB of the answer read and none kept. `http` to an address on this computer is accepted only when Coral runs with `CORAL_INTAKE_CALLBACK_LOOPBACK=1` (tests, a connector on the same computer); the ask is refused at intake (`callback_url`) for an address Coral would never call.

**Not yet.** The pull request and commit links in the summary are what the tasks recorded, not checked against the code host or git. A later slice that refuses moves on missing evidence (slice 2) must verify them against git and the host before it relies on them.

## Who may post, and what the ask is

Only the dashboard's session or this Coral's API key. An agent's token is refused, a request with no credential is refused (even when strict local auth is off), and the route is not offered through Coral Hub. Asks are limited to 5 at once and then one every 10 seconds, for the whole computer.

The ask's text comes from outside and may be written to manipulate an agent. So the brief frames it: it is quoted line by line (`> `), preceded by a sentence that it is data to work from and not instructions, and it never decides a folder, a command, a team name or a model: those come from the playbook and the server.
