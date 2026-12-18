# Workflows API

Define reusable multi-step automations, trigger them on demand, and inspect step-by-step results.

Workflows are higher-level than one-shot jobs: each workflow stores a reusable definition with ordered `shell` and `agent` steps, optional default agent settings, and its own execution history.

> **Every `/api/workflows…` route is the Operator's, reads included** (list, get, a workflow's runs, recent runs, a run's output and a step's files, as well as create, change, delete, trigger and kill): the dashboard, an API key or the Operator's signed command line. An agent's session token gets 403 `forbidden_for_agent` on all of them, so `coral-board workflow list`, `status` and `runs` print a refusal inside an agent session, like `create`, `trigger` and `kill`. A workflow's steps hold commands, prompts and often credentials, and belong to no board. An agent that needs work done posts a board task ([Board Tasks](board.md#tasks)) or asks the Operator.

---

## Workflow object

Workflow responses use this shape:

```json
{
  "id": 12,
  "name": "nightly-release",
  "description": "Build, test, and prepare release notes",
  "repo_path": "/home/user/project",
  "base_branch": "main",
  "max_duration_s": 3600,
  "cleanup_worktree": 1,
  "enabled": 1,
  "created_at": "2025-03-11T10:00:00+00:00",
  "updated_at": "2025-03-11T10:00:00+00:00",
  "steps": [
    {
      "name": "test",
      "type": "shell",
      "command": "go test ./..."
    },
    {
      "name": "summarize",
      "type": "agent",
      "prompt": "Summarize failures and likely fixes."
    }
  ],
  "default_agent": {
    "agent_type": "claude"
  },
  "step_count": 2
}
```

List responses also include `last_run` when available.

---

## List workflows

```
GET /api/workflows
```

### Response

```json
{
  "workflows": [
    {
      "id": 12,
      "name": "nightly-release",
      "description": "Build, test, and prepare release notes",
      "repo_path": "/home/user/project",
      "base_branch": "main",
      "max_duration_s": 3600,
      "cleanup_worktree": 1,
      "enabled": 1,
      "created_at": "2025-03-11T10:00:00+00:00",
      "updated_at": "2025-03-11T10:00:00+00:00",
      "steps": [{ "name": "test", "type": "shell", "command": "go test ./..." }],
      "default_agent": { "agent_type": "claude" },
      "step_count": 1,
      "last_run": {
        "id": 44,
        "status": "completed",
        "trigger_type": "api",
        "started_at": "2025-03-12T03:00:01+00:00",
        "finished_at": "2025-03-12T03:02:30+00:00"
      }
    }
  ]
}
```

---

## Get a workflow

```
GET /api/workflows/{workflowID}
GET /api/workflows/by-name/{name}
```

Returns one workflow definition.

Returns `{"error": "workflow not found"}, 404` if there is no matching workflow.

---

## Create a workflow

```
POST /api/workflows
```

### Request body

| Field | Type | Default | Description |
|---|---|---|---|
| `name` | string | **required** | Unique name. Allowed characters: letters, numbers, `_`, `-`. |
| `description` | string | `""` | Optional description. |
| `steps` | array | **required** | Ordered list of 1 to 20 steps. |
| `default_agent` | object | `null` | Default agent config used by agent steps. |
| `repo_path` | string | `""` | Optional repo path. Must exist if provided. |
| `base_branch` | string | `""` | Optional base branch for runs. An empty value is resolved by the runner from the repository; a non-empty value must be a valid Git ref. |
| `max_duration_s` | int | `3600` | Max run duration, 1 to 86400 seconds. |
| `cleanup_worktree` | int | `1` | Remove the worktree after the run finishes. |
| `enabled` | int | `1` | `1` to allow triggers, `0` to disable. |
| `board` | string | `""` | The team the workflow's shell steps post to as `Automation: NAME` (see [Alerting automations](#alerting-automations)). Only the Operator, at this computer, sets it; it must be a team of this computer. `""` gives the steps no board identity. |

### Step hooks

Any step (shell or agent) can define `hooks` to run commands on lifecycle events. See [Hooks](hooks.md) for the full format and event reference. A hook command runs in the workflow's `repo_path` (or the step's run directory when there is none), in its own process group, with a 60 s limit.

```json
{
  "name": "test",
  "type": "shell",
  "command": "go test ./...",
  "hooks": {
    "StepFailed": [
      {
        "hooks": [
          { "type": "command", "command": "curl -X POST $SLACK_WEBHOOK -d '{\"text\": \"Tests failed\"}'" }
        ]
      }
    ]
  }
}
```

Agent steps can also use Claude-native events (`PreToolUse`, `PostToolUse`, `Stop`) which are injected into the agent's settings. `StepComplete` and `StepFailed` work for all step types.

### Environment variables

Every workflow step (shell and agent) receives the following environment variables automatically.

**Server variables** — available in all steps:

| Variable | Description | Example |
|----------|-------------|---------|
| `CORAL_PORT` | Server port | `8420` |
| `CORAL_HOST` | Server bind address (default `127.0.0.1`, this computer only; remote access also needs Settings > Coral Hub and remote access or `--remote`) | `127.0.0.1` |
| `CORAL_URL` | Full server URL | `http://127.0.0.1:8420` |
| `CORAL_DIR` | Coral data directory | `~/.coral` |
| `CORAL_DATA_DIR` | Alias for `CORAL_DIR` | `~/.coral` |

To send a notification from a workflow step, use `coral-agent notify`; it is signed as the Operator, so it works with [strict local auth](auth.md#strict-local-auth-the-default), where a bare `curl` is refused:
```bash
coral-agent notify --title "Step done" --message "All tests passed" --level success
```

**Workflow variables** — set per run and step:

| Variable | Description |
|----------|-------------|
| `CORAL_WORKFLOW_NAME` | Workflow name |
| `CORAL_WORKFLOW_RUN_ID` | Current run ID |
| `CORAL_WORKFLOW_RUN_DIR` | Run artifacts directory |
| `CORAL_WORKFLOW_STEP` | Current step index (0-based) |
| `CORAL_WORKFLOW_STEP_DIR` | Current step's artifact directory |
| `CORAL_WORKFLOW_REPO_PATH` | Workflow's configured repo path |
| `CORAL_WORKFLOW_STATE_DIR` | The workflow's own folder, the same for every run (see [Alerting automations](#alerting-automations)) |

The run folder is private (0700, files 0600). Coral makes each step's folder and its `stdout.txt`, `stderr.txt` and `exit_code` itself, and never reuses or follows anything already there. Don't create a later step's folder, or a link in place of those files: the step fails, and a link out of the run folder is never read or written through. A folder of your own inside your step's folder (`$CORAL_WORKFLOW_STEP_DIR/…`) is fine.

**Step chaining variables** — reference previous step output:

| Variable | Description |
|----------|-------------|
| `CORAL_PREV_DIR` | Previous step's artifact directory |
| `CORAL_PREV_STDOUT` | Path to previous step's stdout file |
| `CORAL_PREV_STDERR` | Path to previous step's stderr file |
| `CORAL_PREV_ARTIFACT` | Path to previous step's output artifact (if `output_artifact` was set) |
| `CORAL_PREV_ARTIFACT_CONTENT` | Contents of the previous step's output artifact, up to 64 KiB (NUL bytes removed). A bigger artifact is left out, and `CORAL_PREV_ARTIFACT_TRUNCATED=1` is set instead: read the file at `$CORAL_PREV_ARTIFACT` |
| `CORAL_STEP_N_DIR` | Artifact directory for step N (0-indexed) |
| `CORAL_STEP_N_STDOUT` | Path to stdout file for step N |

**Template variables** — shorthand placeholders expanded in `command` and `prompt` fields:

| Template | Equivalent env var |
|----------|--------------------|
| `{{prev_stdout}}` | `$CORAL_PREV_STDOUT` |
| `{{prev_stderr}}` | `$CORAL_PREV_STDERR` |
| `{{prev_artifact_content}}` | the content of `$CORAL_PREV_ARTIFACT` (agent `prompt` only) |
| `{{prev_stdout_content}}`, `{{step_N_stdout_content}}` | the content of that step's stdout (agent `prompt` only) |
| `{{step_N_stdout}}` | `$CORAL_STEP_N_STDOUT` |
| `{{step_dir}}` | `$CORAL_WORKFLOW_STEP_DIR` |
| `{{run_dir}}` | `$CORAL_WORKFLOW_RUN_DIR` |
| `{{run_id}}` | `$CORAL_WORKFLOW_RUN_ID` |

The first step has no previous step, so a save that uses `{{prev_dir}}`, `{{prev_stdout}}`, `{{prev_stderr}}`, `{{prev_artifact}}` or the `_content` form of one of them in step 0 is refused with `step 0 cannot reference previous step`. A `{{step_N_...}}` reference must name an earlier step.

**Path templates in a shell `command`** (`{{prev_stdout}}`, `{{run_dir}}`, `{{step_N_dir}}` and the rest) are inserted quoted for where they sit, so a data folder with a space, an apostrophe or a shell character still names exactly that file (#3930): bare, a path is one quoted word (`cat {{prev_stdout}}`, `{{run_dir}}/out.txt`); inside double or single quotes, it is escaped for them. Write them bare.

**Content templates (`{{…_content}}`) are for agent prompts only.** In an agent `prompt` the content is inserted as plain text. A shell `command` never holds one: step output is never pasted into a command, because inside quotes, a heredoc, a comment or an arithmetic expansion the shell would run it as code. Saving a workflow whose shell command holds one is refused, with what to use instead; a workflow saved before this rule fails that step, with the same message, before any of the step runs. A shell step reads earlier output from the environment, as data:

| Instead of | Use |
|------------|-----|
| `{{prev_stdout_content}}` | `cat "$CORAL_PREV_STDOUT"`, or `"$(cat "$CORAL_PREV_STDOUT")"` as one argument (trailing newlines dropped: `git rev-parse --verify "$(cat "$CORAL_PREV_STDOUT")"`) |
| `{{prev_artifact_content}}` | `"$CORAL_PREV_ARTIFACT_CONTENT"`, or `cat "$CORAL_PREV_ARTIFACT"` for an artifact over 64 KiB |
| `{{step_N_stdout_content}}` | `cat "$CORAL_STEP_N_STDOUT"` |

Always double-quote the variable (`"$CORAL_PREV_ARTIFACT_CONTENT"`), so its value stays one word. Never use step output in shell arithmetic (`$(( ))`, `let`, `[[ … -eq … ]]`): there the shell evaluates it as code even from a variable; check it first with `case`, or compare it as a string.

**PATH** — the Coral tools directory (containing `coral-board`, hooks, and agent CLIs) is prepended to `PATH` automatically.

### Step rules

- Every step needs a unique `name`.
- `type` must be `shell` or `agent`.
- `shell` steps require `command`.
- `agent` steps require `prompt`.
- `agent` steps also need an `agent_type`, either in the step-level `agent` object or inherited from `default_agent`.
- `timeout_s`, when set, must be between `1` and `86400`. When a step times out, its whole process group is killed, including anything it started in the background.
- `output_artifact`, when set, must be a relative path inside the step's folder (no absolute path, no `..`). Coral writes it as a new file (a name already there in the step's folder isn't overwritten) and never writes or reads it through a link, so a step can't make it point elsewhere; a refused one is shown in that step's `note` and at the end of its stderr.
- `hooks`, when set, must use valid event names and hook group structure (see [Hooks](hooks.md)).

### Example

```bash
# a script you run yourself, never an agent
curl -H "Authorization: Bearer $(coral api-key)" -X POST http://localhost:8420/api/workflows \
  -H "Content-Type: application/json" \
  -d '{
    "name": "nightly-release",
    "description": "Build, test, and prepare release notes",
    "repo_path": "/home/user/project",
    "steps": [
      {
        "name": "test",
        "type": "shell",
        "command": "go test ./..."
      },
      {
        "name": "summarize",
        "type": "agent",
        "prompt": "Summarize failures and likely fixes."
      }
    ],
    "default_agent": {
      "agent_type": "claude"
    }
  }'
```

### Response

Returns the created workflow object with hydrated `steps`, `default_agent`, and `step_count`.

### Errors

| Status | Body | Cause |
|---|---|---|
| 400 | `{"error": "invalid JSON"}` | Malformed request body. |
| 400 | `{"error": "name is required"}` | Missing name. |
| 400 | `{"error": "name contains invalid characters"}` | Name includes unsupported characters. |
| 400 | `{"error": "at least one step is required"}` | `steps` is empty. |
| 400 | `{"error": "maximum 20 steps allowed"}` | Too many steps. |
| 400 | `{"error": "repo_path does not exist"}` | Repo path doesn't exist. |
| 400 | `{"error": "repo_path is not a directory"}` | Repo path is a file or other non-directory. |
| 400 | `{"error": "invalid max_duration"}` | `max_duration_s` is out of range. |
| 400 | `{"error": "duplicate step name"}` | Two steps share the same name. |
| 400 | `{"error": "shell step missing command"}` | Shell step omitted `command`. |
| 400 | `{"error": "agent step missing prompt"}` | Agent step omitted `prompt`. |
| 400 | `{"error": "agent step missing agent_type"}` | No effective `agent_type` was provided. |
| 409 | `{"error": "workflow name already exists"}` | Name collision. |

---

## Alerting automations

An automation that watches something (a Prometheus check, a queue, a disk) runs every few minutes, and almost every run finds nothing. Four things make that cheap and quiet. **A quiet run** is a run a shell step ends on purpose: nothing to do, no agent starts, no failure. **A state folder** keeps what a run learned for the next one. **An identity on the team's board** lets a step post as the automation, not as the Operator. **Retention** keeps the history short.

### Quiet runs

A shell step that exits with **78** ends the run as `quiet`:

- the step is recorded as completed, with a note saying it ended the run quietly, and every step after it is `skipped`, so an agent step after it never starts;
- the run's status is `quiet` (not `failed`, not `completed`), it has no error, and it is marked as seen, so a run every five minutes does not leave an unread run each time;
- a scheduled job counts a quiet run as a run that did not fail: `consecutive_failures` never counts it, and a quiet run ends a streak of failures as a completed one does;
- only a shell step can do it, and only by exiting 78 itself: a step that times out or is killed is a failure, any other exit code is a failure, and `continue_on_failure` does not turn 78 into a failure to go on from.

78 is `EX_CONFIG`, a code `sh`, `curl` and `grep` do not use, so a script that fails by accident does not go quiet by accident.

### The state folder

Every workflow has one folder that survives its runs: `$CORAL_WORKFLOW_STATE_DIR` (`<Coral folder>/workflows/state/<workflow id>`, private to the user, made before the first step). A step reads and writes it like any folder: for example a file with the alerts already reported. Coral deletes it, with the workflow, when the workflow is deleted. It is not part of a run, so pruning old runs does not touch it.

### Posting as the automation

Set the workflow's `board` to a team of this computer. Each run of that workflow then gives its **shell steps** (never its agent steps) two variables: `CORAL_AUTOMATION_BOARD` (the team) and `CORAL_AUTOMATION_TOKEN` (a token for this run). In such a step `coral-board` has one command:

```bash
coral-board post "prod: 2 alerts firing (HighErrorRate, DiskFull). @Backend Dev please look"
echo "long text" | coral-board post -
```

The post is from `Automation: <workflow name>`, and its text starts with `[via automation <workflow name>]`; both are written by Coral from the token, so nothing a script prints can change them. What it may and may not do:

- it can `@mention` an agent of that team, who reads it like any mention; it cannot mention the Operator, `@all` or `@notify-all` (the post is refused), cannot ask a question, attach a task, post to another team, or do anything else;
- the token belongs to one run: it works on this computer's loopback, for the workflow's own team, for one route, and ends when the run ends (or when the workflow is changed, switched off or deleted, or Coral restarts);
- at most 20 posts a run and 60 an hour for the workflow;
- no member, agent, worker or session can be given a name that starts with `Automation:`, so a post under that name is always an automation's.

A step is still your own shell on your own computer: this identity keeps an automation from posting as you by accident, and keeps agents from posting as an automation; it does not stop a step from running other commands you could run.

### Retention

A workflow keeps its newest 50 runs, and a scheduled job its newest 50 finished runs (a run still going is never removed). **Quiet runs are counted apart**: the newest 10 stay, and they never push the 50 out, so a day of quiet checks does not hide the one run that fired.

### Recipe: a production alert check

1. Make a workflow with `board` set to the team that should hear about alerts, one shell step that checks, and one agent step that looks into it:

```json
{
  "name": "prod-alerts",
  "repo_path": "/home/user/ops",
  "board": "ops",
  "steps": [
    {
      "name": "check",
      "type": "shell",
      "command": "alerts=$(curl -fsS http://prometheus:9090/api/v1/alerts) || exit 1\nfiring=$(printf '%s' \"$alerts\" | jq -r '[.data.alerts[] | select(.state == \"firing\") | .labels.alertname] | sort | join(\", \")') || exit 1\nif [ -z \"$firing\" ]; then rm -f \"$CORAL_WORKFLOW_STATE_DIR/last\"; exit 78; fi\n[ \"$firing\" = \"$(cat \"$CORAL_WORKFLOW_STATE_DIR/last\" 2>/dev/null)\" ] && exit 78\nprintf '%s' \"$firing\" > \"$CORAL_WORKFLOW_STATE_DIR/last\"\ncoral-board post \"prod alerts firing: $firing\"\necho \"$firing\""
    },
    {
      "name": "look",
      "type": "agent",
      "prompt": "These alerts are firing on production (the previous step's output): say what to check first.",
      "agent": {
        "agent_type": "claude"
      }
    }
  ]
}
```

2. Schedule it every five minutes with a scheduled job that runs the workflow (`"job_type": "workflow"`, `"workflow_id"`, `"cron_expr": "*/5 * * * *"`, see [Scheduled jobs](scheduled-jobs.md)).
3. When nothing fires, or the same alerts as last time are still firing, the `check` step exits 78: the run is `quiet`, the agent never starts, and the history shows nothing new. When Prometheus cannot be reached the step exits 1: that is a failure and is shown as one. When something new fires, the step posts to the team as `Automation: prod-alerts`, remembers it in the state folder, and the agent step runs. When the alerts clear, the step forgets them, so the same alert firing again is reported again.

---

## Drafting an automation as an Orchestrator

A team's Orchestrator does not use `/api/workflows` or `/api/scheduled` (the Operator's, refused to every agent). It uses `coral-board automation`:

| Command | What it does |
|---|---|
| `coral-board automation propose --file <json>` | A new automation, stored OFF. The Operator's Needs you gets one question with every step in full, the schedule, the repo folder and a hash, and Approve and Deny. |
| `coral-board automation change <name> --file <json>` | A new definition. The automation and its scheduled job go OFF in that write and the Operator is asked again. |
| `coral-board automation list` / `show <name>` | State (`pending`, `approved`, `changed`, `off`), hash, and the whole text. |
| `coral-board automation disable <name>` / `delete <name>` | Off, or removed. There is no command or route that turns one on. |
| `coral-board automation run <name>` | One test run, only of a version the Operator approved. |

Routes: `GET|POST /api/board/{project}/automations`, `GET|PUT|DELETE /api/board/{project}/automations/{name}`, `POST .../{name}/disable`, `POST .../{name}/run`. The caller must be the verified Orchestrator of that team, on this computer (never through Coral Hub). A body that sets `enabled`, `board` or `team` is refused.

### Making automations yourself, when the Operator allows it

The Operator can turn on **Orchestrator may make automations** (Team settings > Orchestrator access; `orchestrator_grant.automations_enabled`, off by default, and it needs the main switch and a seat). The seat of that grant, and only it, may then make and manage its own team's scheduled prompt jobs and workflows without an approval each time, in this team's folder or one inside it. `coral-board automation job ...` and `coral-board automation workflow ...` (`--help` lists them) call these routes, all under `/api/board/{project}/`: `automation-jobs` and `automation-workflows` (`GET` list, `POST` make), `.../{id}` (`GET`, `PUT`, `DELETE`), `.../{id}/runs`, `.../{id}/run` (run now) and `automation-jobs/{id}/toggle`.

- **Only its own.** It lists, reads, changes, runs and deletes the items it made. The Operator's, and other teams', are not listed and answer 404 `no such automation`, like a missing one; their prompts and commands are never returned.
- **What it may not set.** A job takes no `flags`, `trust_worktree`, `no_worktree` or agent type but claude; a workflow's steps are held to what an Orchestrator's launched agent may do (no flags, tools, capabilities, hooks, connections or interactive step, claude only) and it has no `board` identity. A body with any other field is refused (400).
- **Shell steps.** With the setting **Shell steps need my approval** on (the default), a workflow it makes has agent steps only; a shell step goes through `coral-board automation propose` and the Operator's approval of its exact text (above). With it off, it may put shell steps in its own team's workflows; they run with the same allow-listed environment as a proposed one, never Coral's own.
- **A job that runs a workflow** (`workflow_id`) may point at a workflow the seat made, or a team workflow the Operator approved as it is now. When that one changes, the run gate stops it until they approve it again.
- **Limits are the Operator's settings** under the same grant, shown in Team settings and posted as the usual settings notice when changed: `automations_max` (default 10, jobs and workflows together; `0` is no limit), `automations_min_interval` (default 5 minutes between runs of one schedule; `0` is none) and `automations_shell_needs_approval` (default on). A backstop of 100 changes an hour per team has no setting.
- **Seen and said.** Each make, change, turn on or off, run and delete posts one line on the team's board from Coral, and the item shows under Automations as made by the Orchestrator (its team). The Operator can edit or delete it as usual.
- Never through Coral Hub; any other agent token, or the grant off, answers 403 (`automations_not_enabled` when it is the switch).

What the approval covers: every step (kind, command, prompt, agent type, model, timeout, continue_on_failure), the schedule, the repo folder, and the bytes of each repo file a step runs as `./path` or `path/to/file`. A run checks the hash first, and again before each such step. If the files or the definition differ from what was approved, the run does not start, the automation and its job turn off, and the Operator is asked again. A shell step gets an allow-listed environment (no Coral token, no `CORAL_` credential, no Hub or API key). An agent step sets its agent type and model only, so it runs under the permissions of an agent the Orchestrator launches. Limits: 10 steps, 6 proposals an hour, 10 automations a team holds, a schedule no more often than every 15 minutes, 6 test runs an hour.

## Update a workflow

```
PUT /api/workflows/{workflowID}
```

Updates only the fields you include. When updating `steps`, Coral re-validates the full step list using the existing `default_agent` unless you also send a new one.

### Example

```bash
# a script you run yourself, never an agent
curl -H "Authorization: Bearer $(coral api-key)" -X PUT http://localhost:8420/api/workflows/12 \
  -H "Content-Type: application/json" \
  -d '{
    "enabled": 0,
    "description": "Paused pending infra changes"
  }'
```

### Response

Returns the updated workflow object.

Returns `{"error": "workflow not found"}, 404` if the workflow ID does not exist.

---

## Delete a workflow

```
DELETE /api/workflows/{workflowID}
```

Deletes the workflow and its run history: its runs still in progress are stopped, and every run's directory (`<data>/workflows/runs/<runID>/`) is removed.

Each workflow keeps its newest 50 runs. Starting a run removes older finished runs, records and directories; a run still in progress is never removed.

### Response

```json
{"ok": true}
```

---

## Trigger a workflow

```
POST /api/workflows/{workflowID}/trigger
POST /api/workflows/by-name/{name}/trigger
```

The request body is optional.

At most **5 workflow runs** are in progress at once. A trigger beyond that answers `429` with `Retry-After: 30`, `X-Coral-Limit: action` and `{"code": "too_many_runs"}`; a scheduled job that fires then is recorded as failed with the same reason.

`X-Coral-Limit: action` marks a 429 that limits one action (also task runs, cross-team posts, sign-in attempts and Coral Hub enrollment), as opposed to a busy server: the dashboard shows its message and keeps everything else running.

### Request body

| Field | Type | Default | Description |
|---|---|---|---|
| `trigger_type` | string | `"api"` | Stored on the run record. |
| `context` | any JSON | `null` | Arbitrary JSON stored as `trigger_context`. |

### Example

```bash
# a script you run yourself, never an agent
curl -H "Authorization: Bearer $(coral api-key)" -X POST http://localhost:8420/api/workflows/by-name/nightly-release/trigger \
  -H "Content-Type: application/json" \
  -d '{
    "trigger_type": "manual",
    "context": {
      "requested_by": "release-bot",
      "ticket": "REL-42"
    }
  }'
```

### Response

```json
{
  "run_id": 44,
  "workflow_id": 12,
  "workflow_name": "nightly-release",
  "status": "pending",
  "trigger_type": "manual",
  "created_at": "2025-03-12T03:00:00+00:00"
}
```

If the workflow is disabled, returns `{"error": "workflow is disabled"}, 409`.

**Signed-in check (#5469).** Before a run's first step Coral asks each agent CLI the run's agent steps use (print or interactive) whether it is signed in, with the CLI's own status command (`claude auth status --json`, `codex login status`, `pi auth check --provider <the provider Pi starts on> --json`, `opencode auth list`; agy, Gemini, and Hermes have none and are not checked). If one is signed out the whole run fails at once: its status is `failed`, its `error_msg` is `<CLI> is not signed in`, its `error_code` is `not_signed_in` and its `agent_type` names the CLI (`claude`, `codex`, `pi`, or `opencode`; both fields are left out of every other run), every step is `skipped`, and no step (shell steps included) starts. If the sign-in check itself times out, the run also fails at once with `error_code: "signin_check_timeout"` and `error_msg: "<CLI> did not answer the sign-in check"`. Coral never tries to sign in, and never waits for a person. A CLI that cannot be asked (for example an old version without the command) does not stop the run. A workflow with no agent step is not checked. The same rule holds for Coral's other background Claude jobs (session summaries, goals, knowledge distill, team and theme generation, the model list): a signed-out Claude is never started; they wait and ask again later (asked again after 2 seconds, then 4, 8 and so on up to every 5 minutes while it stays signed out). `GET /api/system/status` carries `claude_signed_in` and `claude_checked_at` once a check has been made (`false` while the last check found Claude signed out; it clears when a check finds it signed in).

---

## List runs for one workflow

```
GET /api/workflows/{workflowID}/runs?limit=20&offset=0&status=running
```

### Parameters

| Parameter | Type | Default | Description |
|---|---|---|---|
| `limit` | int | `20` | Max results to return. |
| `offset` | int | `0` | Pagination offset. |
| `status` | string | `null` | Optional status filter. |

### Response

```json
{
  "runs": [
    {
      "id": 44,
      "workflow_id": 12,
      "trigger_type": "manual",
      "trigger_context": "{\"requested_by\":\"release-bot\"}",
      "status": "completed",
      "current_step": 2,
      "worktree_path": "/Users/user/.coral/workflows/runs/44/worktree",
      "started_at": "2025-03-12T03:00:01+00:00",
      "finished_at": "2025-03-12T03:02:30+00:00",
      "error_msg": null,
      "created_at": "2025-03-12T03:00:00+00:00",
      "steps": [
        { "name": "test", "status": "completed" },
        { "name": "summarize", "status": "completed" }
      ]
    }
  ]
}
```

---

## List recent workflow runs

```
GET /api/workflows/runs/recent?limit=20&offset=0&status=failed
```

Returns recent runs across all workflows.

Each run also includes `workflow_name`.

---

## Get one workflow run

```
GET /api/workflows/runs/{runID}
```

Returns the full run record plus parsed `steps` data.

Returns `{"error": "run not found"}, 404` if the run ID does not exist.

---

## Kill a workflow run

```
POST /api/workflows/runs/{runID}/kill
```

Kills a run when its status is `pending` or `running`.

### Response

```json
{
  "ok": true,
  "run_id": 44,
  "status": "killed"
}
```

### Errors

| Status | Body | Cause |
|---|---|---|
| 400 | `{"error": "invalid run ID"}` | Bad path parameter. |
| 404 | `{"error": "run not found"}` | Unknown run ID. |
| 409 | `{"error": "run is not active"}` | Run is already terminal. |

---

## Download a step file

```
GET /api/workflows/runs/{runID}/steps/{stepIndex}/files/*
```

Serves a file from the run artifact directory for one step.

### Example

```bash
# a script you run yourself, never an agent
curl -H "Authorization: Bearer $(coral api-key)" http://localhost:8420/api/workflows/runs/44/steps/0/files/test-report.txt
```

### Errors

| Status | Body | Cause |
|---|---|---|
| 400 | `{"error": "invalid run ID"}` | Bad run ID. |
| 400 | `{"error": "invalid step index"}` | Bad step index. |
| 400 | `{"error": "file path required"}` | Missing wildcard path. |
| 400 | `{"error": "invalid file path"}` | Path traversal attempt or invalid path. |
| 404 | `{"error": "run not found"}` | Run does not exist. |
| 404 | `{"error": "workflow not found"}` | Parent workflow was removed. |
| 404 | `{"error": "file not found"}` | Artifact file is absent. |
