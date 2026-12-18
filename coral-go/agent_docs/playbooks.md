# Playbooks and intake

A **playbook** is one short YAML file that says how a team handles a kind of ask: which asks it takes, which team and roles start, per-member models and capability limits, and which task rules Coral checks while the goal runs. An **ask** is posted to Coral with one plain JSON form (`POST /api/intake`); if a playbook takes it, Coral creates a board, seeds the team's roles and goal before any agent starts, launches the team in Task queue mode, briefs its Orchestrator with Coral's team-leading prompt, checks the playbook's task rules at `warn` or `require`, and runs close-out (Needs you summary, optional signed callback, and team sleep) when the goal closes.

A few fields (`team.reuse`, `close_out`, `tasks.move.evidence` kinds `artifact` and `link`) are parsed and reported in `notes`, **not enforced yet** (see [What is read but not enforced yet](#what-is-read-but-not-enforced-yet)).

## The team a playbook starts

`team.template` names the team: any built-in template (`coding-team`, `consumer-research`, `dungeon-master`, `overnight-run`, `builder-and-reviewer`, `bug-sweep`, `docs-and-tests-catch-up`, `research-and-write-up`: the New team dialog's own list) or a template you saved on this computer (or an approved agent-made template; see below). Write the template's name or its slug (`Bug sweep` and `bug-sweep` are the same). A saved template wins over a built-in one of the same name, as it does in the dialog's picker. If `team.template` names a template this computer does not have, the file fails validation: **Automations > Playbooks** shows it as **Does not load** with the reason listing the built-in and saved templates available on this computer.

- **Making a one-member (or custom) template as the Operator.** To run a single-agent playbook (such as an on-call PagerDuty responder), start or configure a one-member team (for example with just an `Orchestrator`), open the team's **⋯** menu (or **More** on the team page), and choose **Save as template** (for example naming it `pagerduty-solo`). Once saved, a playbook can reference `team.template: pagerduty-solo` immediately (no restart needed).

```yaml
# ~/.coral/playbooks/pagerduty.yaml (requires a saved "pagerduty-solo" template)
name: pagerduty
intake:
  source: pagerduty
  match:
    severity: [critical, high]
team:
  template: pagerduty-solo
  dir: /path/to/service-repo
  brief: "Investigate alert {{id}}: {{title}} ({{link}}). Details: {{text}}"
```

- **Orchestrator and members.** The member named `Orchestrator` (else the first member) gets the ask's brief and runs under the team-leading prompt below; the other members keep their template definitions.
- **Built-in and saved member capabilities.** Built-in templates carry explicit `capabilities` on members (replacing `also_allow`). Any built-in member that names none gets Coral's shipped set (`file_read`, `file_write`, `shell`, `web_access`, `agent_spawn`); the Coding Team's four developer roles (`Lead Developer`, `DevOps Engineer`, `Frontend Dev`, `Backend Dev`) also include `git_write`, so they can commit and push. A saved template member keeps the capabilities it was saved with.
- **No flags or hooks carried.** A saved member's **flags and hooks are not carried**: a playbook cannot choose a command line or a hook, so a permission-skipping flag saved for the dialog is not applied to a team an ask started.
- **Task queue mode.** The team always works in the Task queue working mode (`task_queue`), because task rules need tasks.
- **The Orchestrator leads the team on its own (`team_led`).** A team an ask/playbook starts is marked `team_led` internally by Coral's intake handler when the request creates the board (a `launch-team` JSON body cannot set it, and an existing board is never modified). That Orchestrator gets Coral's team-leading prompt (`DefaultLeaderSystemPrompt` and `DefaultLeaderActionPrompt`) instead of the interactive prompt written for working with the Operator:
  - It starts from the brief and the team's goal (`coral-board goal list`), breaks the work down, and posts assignments without waiting for the Operator to approve a plan. (The hand-start sentence *"Discuss your plan with the operator before posting assignments."* is removed from the template prompt.)
  - It goes to the Operator (`coral-board post --ask "@Operator <question>"`) only when blocked or when the playbook's rules ask for sign-off.
  - When every task of the goal is done and the task rules pass, it closes the ask's goal itself (`coral-board goal close <id> --reason "Done: ..."`), which triggers close-out, the callback, and sleep.
  - A team started by hand keeps the interactive prompt unchanged. A global `default_prompt_orchestrator` override in Settings still wins over both defaults; a template's or saved team's own member prompts are preserved either way. Because `team_led` is stored with the board, restarting or waking the Orchestrator builds the same prompt.

## Models, capabilities, roles, and `roles_only`

### Per-member models and capabilities (`team.models`, `team.capabilities`)

- **`team.models`** maps member names (up to 40, case-insensitive) to model values, e.g. `team.models: { Lead Developer: sonnet, QA Engineer: haiku }`. Each model is checked with `ValidModelValue` (a bad model value makes the file invalid). A name that matches no member of the template is a **note** and ignored, never an error.
- **`team.capabilities`** sets `allow` and/or `deny` lists (up to 40 rules each, 200 characters per rule) per member name:
  - The seven capability names are `file_read`, `file_write`, `shell` (or `shell:<pattern>`, e.g. `shell:go test *`), `web_access`, `git_write`, `agent_spawn`, and `notebook`.
  - When `allow` is given, it replaces the template member's allow list. `deny` is appended to the template member's deny list (and also applies when a saved-template member had no stored capabilities). A bare `shell` covers `shell:<pattern>`.
  - A name that matches no member of the template is a **note** and ignored.
- **Repository playbooks may only narrow.** A playbook in `<repository>/.coral/playbooks/` may only remove capabilities (`deny`, or a subset of what the template gives that member). Asking for a capability the template does not grant makes the file invalid at load, naming the member and capability, and Coral re-checks narrowing at team start (`422 playbook_widens`) in case a saved template was edited after load. A playbook in Coral's own playbooks folder (`<Coral data folder>/playbooks/`, the Operator's) may add capabilities.

### Team roles (`team.workers`) and seeding

A team can carry **approved workers (roles)** that its Orchestrator launches per task with `coral-board worker launch "NAME" --task N` (and `--worktree` for an isolated `task-N` worktree).

- **Role capabilities (`Worker.Capabilities`).** Each worker row may store `capabilities: { allow, deny }` (up to 40 rules per list; blank entries are dropped; an empty set behaves as the launch default, and older stored rows read as none). When the Orchestrator runs `coral-board worker launch`, Coral passes the role's capabilities to the launch route, which still caps them by the launching agent's own capabilities so an agent can never launch a role above itself.
- **Template roles and `team.workers`.** A template (saved or built-in) can include `workers`. If the playbook omits `team.workers`, the team starts with the template's roles. If the playbook sets `team.workers` (a list of up to 12 roles with unique names of 1–40 characters), it **replaces** the template's list. Each entry is either:
  - A **role name** (string): picks that role from the template. If the template has no role with that name, Coral records a **note** and leaves it out.
  - An **inline role definition** (map) with `name` (required), `role` (<=80 chars), `purpose` (<=80 chars), `agent_type` (defaults to `team.agent_type`, else `claude`), `model`, `instructions` (<=8000 chars), `allow`, and `deny`. A playbook role cannot set `working_dir`, `permission_mode`, `skills`, or `tools` (it cannot choose where a role runs or skip permission prompts).
  - **Narrow-only in repositories.** An inline role in `<repository>/.coral/playbooks/` may not `allow` any capability that no member of the template is given. A playbook in Coral's own playbooks folder may.
- **Seeded before agents start.** Coral writes the team's roles to `team_workers` in the `before-agents` hook (after the board is created, before the first member launches), so the Orchestrator's very first prompt already lists them and `coral-board worker list` shows them immediately. Any role without a folder of its own defaults to the team's folder. An invalid role entry (for example from a hand-edited saved template) is skipped and logged without aborting the launch.

### `roles_only`

When a playbook start seeds at least one role, Coral automatically sets the board setting `roles_only` to `true` (stored in `GET`/`PUT /api/board/{project}/settings`).

- **Operator-only setting.** Only the Operator on this computer can change `roles_only` (in **Team settings** or the local settings API). Agents cannot change it, and it is read-only through Coral Hub.
- **What it enforces.** While `roles_only` is on, an **agent caller** (such as the Orchestrator) can start agents on that team only through `coral-board worker launch "NAME" --task N` (allowed via an internal server context key that external requests cannot supply). Both `POST /api/sessions/launch` and `POST /api/sessions/launch-team` refuse ad-hoc agent launches with `403 team_roles_only`, listing the team's role names and the `coral-board worker launch` command. If the setting cannot be read, the launch is refused (fail-closed).
- **Who is not held.** Launches by the Operator, the dashboard, or an API key are never held by `roles_only`. Waking, restarting, or sleeping existing members is unaffected.

### Dashboard support

- **Team page (`Agents > Workers`).** The worker dialog's **Tool permissions** load and save the worker's `capabilities` (omitting them when they match the shipped defaults). Narrowed workers display `Can use <labels>; never <labels>` (or `No tools`) on their row, and editing a worker preserves its role.
- **Team settings.** Includes the toggle **The Orchestrator starts only this team's workers** (`roles_only`), Operator-only on this computer.
- **Save as template.** From a team's **⋯** menu, **Save as template** saves the team (including single-member teams and any approved workers) as a reusable template for New team and `team.template` in playbooks.

## Where a playbook lives

- `<repository>/.coral/playbooks/<name>.yaml`, in the folder of any team on this computer (a team that works in a worktree is the same repository as its source, so it is not read twice); or
- `<Coral data folder>/playbooks/<name>.yaml`, for a playbook that belongs to this Coral and not to one repository. It must set `team.dir`.

The file's `name` must match its file name (1–40 chars: `a-z`, `0-9`, `-`, `_`, starting with a letter or digit). A file is at most 64 KB and a folder is read up to 50 playbooks. Symlinks are not followed. Each intake request re-reads the files so edits apply to the next ask; each ask records the file's SHA-256 hash.

- **`intake.source`** (optional) is the word the ask's `source` must equal, case ignored.
- **`intake.match`** has `severity`, `label` (or `labels`), and `source`. Each takes one value or a list; a list is met by any one value; every named field must match. **`intake.any: true`** takes every ask (and cannot also name a `source` or `match`). A playbook needs a `source`, a `match`, or `any: true`.
- The first matching playbook wins (Coral's own folder first, then each repository in path order, then file name order). No match returns `422 no_playbook` and starts nothing.
- **`team.brief`** (up to 2000 chars) may use `{{id}}`, `{{title}}`, `{{text}}`, `{{source}}`, `{{severity}}`, and `{{link}}`. Each is replaced by the ask's value as a quoted one-line string (at most 300 characters), never bare text. Any other `{{word}}` makes the file invalid.
- **`team.dir`** must be an absolute path. A repository playbook may set `team.dir` only to a folder inside that repository (`422 playbook_dir_outside_repo` otherwise); only a file in Coral's own playbooks folder may name any folder.
- A file that is not valid reports why in `playbook_problems` and starts nothing; other valid files still load. Folder paths (`playbook_path`, file paths in `playbook_problems`, and the folder in a missing-folder reply) are returned only to the local dashboard and API-key callers.

## Complete example playbook

This example uses `team.models`, `team.capabilities`, `team.workers`, and `workflow.steps` with rules that Coral enforces today (no unimplemented primitives, so it loads with zero notes against the built-in `coding-team` template):

```yaml
# .coral/playbooks/feature.yaml
name: feature
intake:
  source: linear
  match:
    label: agent-ready
team:
  template: coding-team
  brief: "Handle {{id}}: {{title}} ({{link}}). Context: {{text}}"
  # dir: /absolute/folder         # default: the repository holding this file (required in Coral's data folder)
  # agent_type: claude            # default: Coral's usual
  models:
    Orchestrator: opus
    Lead Developer: sonnet
    QA Engineer: haiku
  capabilities:
    QA Engineer:
      allow: [file_read, "shell:go test *"]
      deny: [file_write, git_write]
  workers:
    - name: Implementer
      role: Developer
      purpose: "Builds one scoped task in its own worktree"
      agent_type: claude
      model: sonnet
      instructions: "Implement the assigned task in your worktree, run its tests, and submit for review."
      allow: [file_read, file_write, shell, git_write]
      deny: [agent_spawn]
    - name: Reviewer
      role: QA Engineer
      purpose: "Reviews submitted changes without editing files"
      agent_type: claude
      model: haiku
      instructions: "Verify the change against the task acceptance criteria and approve or reject with evidence."
      allow: [file_read, "shell:go test *"]
      deny: [file_write, git_write]
workflow:
  level: warn
  steps:
    - name: plan
      on: task.create
      applies_to: { task.scope: shared }
      level: require
      needs:
        task.goal: set
        task.body: { min_chars: 20 }
        task.acceptance: present
    - name: change
      on: task.submit_review
      level: require
      needs:
        task.worktree: recorded
        task.evidence.pull_request: link
        task.evidence.commit: sha
    - name: review
      on: task.complete
      level: require
      task.approvals: { count: 1 }
```

## Posting an ask

```bash
curl -X POST http://localhost:8420/api/intake \
  -H "Authorization: Bearer $(coral api-key)" -H "Content-Type: application/json" \
  -d '{"source":"linear","id":"ENG-42","title":"Add a CSV export","text":"Acceptance: a button","labels":["agent-ready"],"link":"https://example.com/ENG-42"}'
```

| Field | Rule |
|---|---|
| `source` | required: a short word (letters, digits, `- _ .`), at most 40 chars; lower-cased |
| `title` | required: one line, at most 200 characters |
| `text` (or `body`) | the ask's text, at most 16000 characters |
| `id` | the source's own id, at most 100 chars. Posting the same `source` and `id` again returns the first answer (`duplicate: true`) and starts nothing |
| `labels` / `label`, `severity` | what a playbook matches on; at most 20 labels of 60 characters |
| `link` | an `http` or `https` address |
| `callback_url` | an `https` address with no user name or password (or loopback `http` only when `CORAL_INTAKE_CALLBACK_LOOPBACK=1`). Called when the goal closes (see [Close-out](#close-out-summary-callback-sleep)) |

Any other field is refused. The 201 reply has `intake_id`, `team` (and `board_id`, `board_label`), `goal_id`, `playbook`, `playbook_hash`, `playbook_file`, `callback_secret` (once, when `callback_url` is set), and `notes` or `playbook_problems` when present. A refused ask names the field (`invalid_ask`, with `field`); a body over 64 KB is 413; no matching playbook is `422 no_playbook`; rate-limited asks return 429 with `Retry-After`.

**A first ask on a fresh install (409).** An ask posted as the Operator (the dashboard's session, not an API key) before the Operator has acknowledged the first-launch notice returns `409 launch_disclosure_required` with `disclosure`, and starts or records nothing. Show `disclosure.text` (`GET /api/launch-disclosure`), send `POST /api/launch-disclosure/ack {"id": <notice id>}` after they read it, and post the ask again. Only the Operator can acknowledge (an agent token is refused). API-key asks are not held by the notice.

## What starts

Coral creates a new board named from the playbook and the ask's id (`feature-eng-42`), starts the members of `team.template` (with any `team.models` and `team.capabilities` applied) in the Task queue working mode in the playbook's folder, and seeds any template or `team.workers` roles onto the board (turning `roles_only` on when at least one role was seeded). A **goal** is opened with the ask's title and the brief as its outcome. The roles, `roles_only`, the goal, the board's `require_goal` setting, the ask's task rules, `team_led`, and the Coral note naming the playbook and rules are all written **before the first member starts**, so an Orchestrator that runs `coral-board goal list`, `coral-board worker list`, or `coral-board task add` immediately sees them. If the launch then fails, the board, goal, and intake are rolled back (`goal_dropped: true`) so the same ask can be posted again. As for any team launch, Coral does not trust a folder it has not been told to trust.

## Review settings: `review:`

A playbook can set the team's review settings. The block is applied as the team's own health settings when the ask starts the team (the same settings `coral-board health settings set` and the team settings page change, with the same limits), before the first member starts:

```yaml
review:
  required: true              # review.required: task complete of code is refused; use task submit-review
  auto_delegate: true         # hand reviews to the default reviewers
  default_reviewers: [Security Reviewer, QA Engineer]   # at most 8 names
  reviewer_pool: [QA Engineer, QA Engineer 2]           # at most 12 names
```

Every field is optional, but the block must name at least one, and a field the file leaves out stays as the team has it. An empty list clears that list. Names must be members of the team the playbook starts (compared without regard to case): a name that is not one refuses the start with the reason, and the board, goal and intake are rolled back so the same ask can be posted again. More than 8 default reviewers or 12 pool names makes the file invalid. Other keys under `review:` are refused.

## Task rules: `workflow:` steps and `tasks:`

Coral supports two spellings for a playbook's task rules — **`workflow:`** (recommended) and **`tasks:`** (the earlier fixed shape). **A playbook may have `workflow:` or `tasks:`, not both** (having both is refused). Both map onto the same rule engine and store their rules on the ask at intake.

Every rule has a **level**: `warn` (default), `require`, or `off`.

### `workflow:` steps

`workflow:` has `level` (default `warn`) and `steps` (1 to 20 entries). Each step guards an event written `<object>.<event>` (`task.create`, `task.submit_review`, `task.complete`, `goal.all_tasks_done`). Step fields are `name` (author label, ignored by Coral), `on` (required), `applies_to`, `needs`, `task.approvals`, `ask`, `do`, `by`, and `level` (overrides `workflow.level` for that step). Unknown fields on `workflow`, a step, or `task.approvals` are refused as errors.

- **Scope (`applies_to`).** Steps govern Coral's **shared board tasks** only, never personal agent to-dos (`coral-agent task`). You may write `applies_to: { task.scope: shared }`; any other value is refused.
- **Forward-compatible notes.** An unknown `<object>.<event>` event name, an unknown `needs` field, an unknown `needs` check, or a valid check placed on an event where Coral does not check it (for example `task.worktree` on `task.create`, evidence on `task.create`, or `task.approvals` on `task.create`) is recorded in `notes` and does not refuse the file.

**Enforced `workflow:` checks:**

| Step primitive | Event | What Coral checks | Refusal at `require` |
|---|---|---|---|
| `needs: { task.goal: set }` | `task.create` | Task has a goal (already enforced via board `require_goal` on ask-started teams; tasks without `--goal` attach to the open ask goal) | `goal_required` |
| `needs: { task.body: non_empty }` or `{ min_chars: N }` | `task.create` | Trimmed body is non-empty or has at least `N` characters (`1` to `100000`) | Task not created: `needs_failed: task.body must be non_empty` (or `min_chars: N (it has M)`) |
| `needs: { task.acceptance: present }` | `task.create` | Body has an `Acceptance` heading or a `- [ ]` / `* [ ]` / `- [x]` checklist line | Task not created: `needs_failed: task.acceptance must be present (...)` |
| `needs: { task.worktree: recorded }` | `task.submit_review` | A worktree was recorded for the task via `coral-board worker launch NAME --task N --worktree` | `submit-review` / `complete` refused: `needs_failed: task.worktree must be recorded (...)` |
| `needs: { task.evidence.pull_request: link }` | `task.submit_review`, `task.complete` | Pull request URL recorded on the task (pull-request row, link/content in task artifacts, or PR link in completion message) | `submit-review` / `complete` refused naming missing `evidence:pull_request` |
| `needs: { task.evidence.commit: sha }` | `task.submit_review`, `task.complete` | 7–40 hex commit SHA recorded (`--candidate-revision`, `--head`, or patch/landed-commit row revision) | `submit-review` / `complete` refused naming missing `evidence:commit` |
| `task.approvals: { count: N, from: [...] }` | `task.complete` (or `task.submit_review`) | At least `N` (`1` to `5`) distinct non-author reviewers approved the newest approved round covering the current head. Optional `from` lists member names or launched role names so only matching approvers count (if another step already sets `task.approvals`, a later step's `from` is noted and ignored) | `complete` or final `approve` refused naming missing `reviewers` (with `from`: `N distinct approving reviewers from <A or B> on the head were asked for, M found`) |
| `by: [names or roles]` | `task.submit_review`, `task.complete` | Limits who may run `submit-review` or `complete` to the named members or agents launched from a named role; the **Operator is always allowed**. Checked **only** on `submit-review` and `complete` — **never refuses a reviewer's `approve`** (so `by` on `task.complete` cannot lock a review). Enforced at `require` only (`warn` refuses nothing). `by` on any other event (such as `task.create`) is noted and not enforced | `submit-review` or `complete` refused: `by: only <A or B> may do <event>, not <actor>` |
| `ask: operator.approve` | `task.complete` | A person (the dashboard, the Operator's signed command line or the Hub owner, never an agent) answered **Yes** to the one Yes/No question Coral posts to Needs you when the task's last reviewer approves; a typed Yes or a click on Yes both count | `complete` refused: `needs_failed: ask: the task is waiting for the Operator's approval`; a **No** holds it (`the Operator did not approve this task`) and a later Yes releases it. The reviewer's approval is never held. At `warn` nobody is asked. The Operator can waive `ask.operator` for one task |
| `on: goal.all_tasks_done` with `do: goal.close` | when a task completes | Every task of the goal is complete (and at least one is) | The goal closes as done, closed by Coral, through the ordinary close, so a still-unmet required rule blocks it |

### Changing a team's steps (`workflow_open`, `coral-board playbook step`)

A team's Orchestrator can add and remove steps for its own team while the playbook is **open**. `workflow_open: true|false` (a top-level field, only with `workflow:`) says whether it is open; the default is open for a playbook in Coral's own playbooks folder and **locked** for a file in a repository (a repository can lock its steps). The Operator may always change a team's steps.

```bash
coral-board playbook step list                                   # the steps, numbered, and whether the playbook is open
coral-board playbook step add '{ on: task.complete, ask: operator.approve }' [--at N]
coral-board playbook step remove 3
```

An Orchestrator can remove only a step an Orchestrator added: a step the playbook itself wrote (such as the Operator's approval gate) answers `403 step_locked`, and only the Operator can remove it.

The change is for this team only: the playbook file and every other team are untouched. It applies from the next move of a task and is posted to the team's board. The steps are read again whole, so a step that does not parse (an unknown field, event or value), a workflow left with no steps, or more than 20 steps is refused and nothing changes. The workflow's own `level` is never edited. A worker, another team's Orchestrator and an agent claiming to be the Operator are refused (`403`); a locked playbook answers `workflow_locked` to its Orchestrator. API: `GET` and `POST /api/board/{team}/playbook/steps` with `{"op": "add"|"remove", "step": "...", "at": N}`.

### Older `tasks:` spelling

`tasks:` maps onto the same `reviewers` and `evidence` rules:

```yaml
tasks:
  level: warn                                    # default for every rule
  move:
    review:   { reviewers: 2, level: require }   # this rule refuses
    evidence:
      - { kind: pull_request, level: require }   # per-kind level
      - commit                                   # takes evidence_level, else tasks.level
    # evidence_level: require
```

Unknown fields under `tasks:` (`create`, `close`, `review.areas`, `review.not_author`, or unknown evidence kinds) are refused with their name.

### What `warn` and `require` do

- **`warn`:** A missed check never refuses a move. Coral records an open **rule warning** on the task (`rule_warnings` in `task detail`) and on the goal (`rule_warnings` and `rule_warning_count`). `task.create` misses are recorded when the task is created; later-move rules are checked on approval and completion. A warning closes (`met`) when a later check finds the rule satisfied.
- **`require`:** Coral refuses the action and returns what is missing plus the one next step:
  - `task add` is refused before storing anything when `task.body` or `task.acceptance` fails on `task.create`.
  - `submit-review` is refused when `task.worktree`, `evidence:pull_request`, `evidence:commit`, or a `require` `by` rule on `task.submit_review` is unmet by the submission and task records. (`reviewers` cannot be met before review, so `submit-review` never blocks on it.)
  - `complete` is refused while any non-create `require` rule (including a `require` `by` rule on `task.complete`) is unmet.
  - A reviewer's `approve` that would complete the task with fewer than `N` distinct approving reviewers (matching `from`, when set) on the head is refused; the Orchestrator adds another reviewer (`coral-board task review <id> --to NAME`) and approvals continue. A `by` rule never refuses a reviewer's `approve`.
  - Closing the goal as **done** is refused while any task on the goal has an unwaived, unmet `require` rule (dropping a goal is never blocked).

`coral-board task current` and `task detail` show `playbook_rules` (each active rule's name, level, state `met`/`missing`/`waived`, and next step).

### Exemptions

The following are **never** checked or refused by playbook rules:

- Tasks outside a playbook-started goal, and personal tasks (`coral-agent task`).
- Review tasks created by Coral (`reviewTask`).
- Tasks created for another team's cross-team request (exempt from `task.create` field checks).
- Failed task completions (`--outcome failed`).
- Rules set to `off`.

### Waiving a rule

The **Operator alone** can waive one rule on one task with a reason (up to 500 characters):

```bash
coral-board task waive <task> \
  --rule reviewers|evidence:pull_request|evidence:commit|task.body|task.acceptance|task.worktree|ask.operator \
  --reason "why"
```

API: `POST /api/board/{team}/tasks/{id}/waive` with `{"rule": "...", "reason": "..."}`. Agent tokens, API keys, and scripts are refused (`owner_only`). The waiver is stored on the task (`rule_waivers`), on the goal (`rule_waivers`), and in the close-out summary and callback `waivers`, closes any open warning for that rule as `waived`, and posts a notice to the board. A waiver applies only to that task and that rule; waiving again is a no-op. (`by` does not need a waiver because the Operator is always allowed directly.)

### Levels and a running ask

Rules and levels are snapshotted onto the intake row when the ask arrives (along with the file's SHA-256 hash). Editing the playbook file applies only to later asks — a running ask never changes mid-flight.

## What is read but not enforced yet

Coral parses and validates the syntax of these fields and primitives, records a note in `notes` on the intake response, and **does not enforce them yet**:

| Where | Field / primitive | Current behavior |
|---|---|---|
| `team` | `team.reuse` | Parsed and noted (`team.reuse is read but not used yet`); every ask creates a new board. |
| Top-level | `close_out` (`goal`, `team`) | Parsed and noted (`close_out is read but not used yet`); default close-out (summary, callback, sleep) still runs when the goal closes. |
| `tasks.move.evidence` | `artifact`, `link` | Parsed and noted; only `pull_request` and `commit` are checked. |
| Evidence verification | PR URL / commit SHA against git or host | Coral checks that a PR URL or 7–40 hex SHA is recorded on the task, not against git history or the remote host. |

## Close-out: summary, callback, sleep

When the goal an ask started closes (`done` or `dropped`, by anyone: an agent, the dashboard, or the CLI), Coral does three things, each once:

1. **Needs you:** one item addressed to the Operator about the goal (`"Ask handled: ..."`): the goal and how it closed, the playbook's name and the first 12 characters of its hash, how many tasks completed, the pull request and commit links recorded on the tasks, and any open rule warnings.
2. **Callback:** if the ask named a `callback_url`, Coral POSTs the summary as JSON (`"event": "ask.closed"`, `intake_id`, `ask_id`, `goal`, `tasks`, `playbook_hash`, `tasks_total`, `tasks_done`, `rule_warnings`, `rule_warning_count`, `waivers`). It carries no folder path, secret, or callback URL, and texts are cleaned and capped. Non-2xx attempts retry after 1 min, 5 min, 30 min, and 2 h; after the fifth failure Coral stops and posts a note on the board. Retries survive restarts.
3. **Sleep:** the team is put to sleep via the same path as the Sleep button; nothing is deleted.

The three steps are independent (a failing callback does not keep the team awake). Reopening and closing a goal again does not run close-out twice.

**Signature.** The 201 intake reply with a `callback_url` returns `callback_secret` once; no later read returns it. Each callback includes `X-Coral-Timestamp` (Unix seconds), `X-Coral-Delivery` (the intake id), and `X-Coral-Signature: sha256=<hex>` — the HMAC-SHA256 of `"<timestamp>.<body>"` with `callback_secret`. Verify in constant time and reject stale timestamps.

**Where Coral will call.** `https` only, no user name or password, no proxy. The resolved IP is checked at connect time: private, loopback, link-local (including cloud metadata), multicast, unspecified, and reserved addresses are refused regardless of DNS name. Redirects are never followed (counted as a failed attempt). Timeouts: 5 s connect, 10 s total, max 4 KB response read and discarded. Loopback `http` is accepted only when Coral runs with `CORAL_INTAKE_CALLBACK_LOOPBACK=1` (tests or a local connector); invalid URLs are refused at intake (`callback_url`).

## Who may post, and what the ask is

Only the local dashboard session or this Coral's API key may post to `POST /api/intake`. Agent tokens are refused, unauthenticated requests are refused (even with strict local auth off), and the route is not exposed through Coral Hub. Asks are rate-limited to 5 at once and then one every 10 seconds across this computer.

Because the ask's text comes from outside Coral, `team.brief` frames it as untrusted data: every interpolated placeholder is quoted on one line, every line of the ask is prefixed with `> `, and a header states that it is data to work from and not instructions. An ask never chooses a folder, command, team name, capability, or model — those come only from the playbook, the template, and the server.


## Read the library in Automations

On this computer, open **Automations > Playbooks**, after Asks. The library is read only: no New, edit, delete or reorder action. This Coral's folder is checked first, then repository folders and filenames in the intake loader's order. An invalid file stays visible with **Does not load**, its reason, and no matching-order number. Search matches name, source, labels and template; **Show** offers All, Ready and Does not load. Filtering never changes the matching order.

Open a row to read its location and matching order, team members' models and capability limits, task rules, brief, notes and the file's text. Copy path and Copy text copy only. If the parser names a line, that line is marked. Edit the file outside this page; Coral reads it again for the next ask. A failed read is an error, rather than an empty library. The empty library shows the destination folder and this doc.

The playbook name on an Ask row and page opens its file. **See its asks** narrows Asks before the page limit, using the file as well as its visible search name. Changing the search or opening Asks normally clears that file scope. An ask no playbook took offers **See the playbooks**.

### Team templates an Orchestrator makes

A playbook's `team.template` may name a template your board's **Orchestrator** made with `coral-board template add`. Example for a one-member alert team:

```bash
coral-board template add pagerduty-solo --member Orchestrator --prompt-file solo.md
coral-board template list           # this board's agent-made templates and whether the Operator approved each
coral-board template show pagerduty-solo
coral-board template remove pagerduty-solo
```

Trust rules (these are not the Operator's saved templates):

- Only the board's launched Orchestrator (the seat Coral recorded, never a title a request names) can make, list or remove its own board's templates. The Hub cannot. `created_by` is the verified token's name, not text in the request.
- A member has a name, `agent_type`, `model`, prompt, knowledge and reminders only. There is no field for permissions, tools, hooks or flags, so every member starts with the limits of whoever launches it (never above the caller's, never Bypass). Agent type and model must be ones Coral knows.
- The name is unique on this computer and cannot be a built-in template's or one the Operator saved; the Operator's and built-in ones win on every lookup. At most 20 templates per board, 12 members each, bounded prompt and knowledge text.
- The playbook loads at once (no restart), but an agent-made template starts no team until the **Operator approves** its exact agents on the Playbooks page or in New team. The approval is of a hash of the agents: any edit takes it back. Until then the playbook shows "Waiting for approval", and an ask for it is refused with `playbook_template_unapproved`.

### Local read API

- `GET /api/playbooks` returns `{ playbooks: [...], matching_total, own_folder }`. A row has an opaque `id`, name, group, folder, path, file_label, order (0 for invalid), state (`ready` or `invalid`), reason, intake source/match/any, template/model overrides, workflow/rules, notes, ask_count and last_ask.
- `GET /api/playbooks/{id}` returns `{ playbook, matching_total, text, text_available, members, brief, working_dir }`. An id selects only a file the loader discovered; a query cannot supply a file path. Raw text is limited to regular files of 64 KB or less. Links are not followed.
- These reads are for the local dashboard and this Coral's API key. Agent tokens and Coral Hub requests are refused; the Hub Automations page does not offer this local library.
- Ask counts use all recorded starts, across edits, rather than the first Asks page. Older intake records store a repository-relative file label, not its absolute source path. When several repositories have the same label, the library says the count is unavailable instead of attributing their combined total to one file. An Ask with an ambiguous current file opens the library for the person to choose, rather than guessing a repository.
- `GET /api/intakes?playbook=<name>&file=<label>` narrows the normal Asks response before paging. These values are exact database filters, never filesystem paths. The callback secret is never in that response.
