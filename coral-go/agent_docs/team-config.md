# Team Configuration (agent.json)

A JSON format for defining multi-agent teams with global defaults and per-agent overrides. Supports heterogeneous teams (mixed models/vendors), fine-grained capabilities, custom hooks, and individual prompts.

Team config files are stored at `~/.coral/teams/<name>.json` and can also be launched inline via the API.

## Schema Overview

### Top-Level Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes* | Team name (used as `board_name` if not set separately). *At least one of `name` or `board_name` required. |
| `board_name` | string | No | Message board name. Defaults to `name`. |
| `working_dir` | string | Yes | Shared working directory for all agents. |
| `board_type` | string | No | Board implementation. Default: `"coral"`. |
| `defaults` | object | No | Global defaults applied to all agents (see below). |
| `agents` | array | Yes | Agent definitions. At least one required. |

### Defaults Object

All fields are optional. Values apply to every agent unless overridden at the agent level.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `agent_type` | string | `"claude"` | CLI to use: `"claude"`, `"codex"`, `"agy"` (Antigravity), `"pi"`, `"opencode"` or `"hermes"`. `gemini` and `antigravity` are accepted aliases; `terminal` starts a plain terminal. The launch handler rejects an unsupported type with 400. Omitting the field still means `claude`. Hermes is not available on Windows. |
| `model` | string | CLI default | Model identifier, vendor-specific (e.g. `"opus"`, `"sonnet"`, `"gemini-3.8-flash-high"`). |
| `capabilities` | object | none | Capabilities (`allow`/`deny`) translated to the agent CLI's own permissions at launch (see [Capabilities](#capabilities)). |
| `flags` | string[] | `[]` | Extra CLI flags passed to every agent. |
| `env` | object | `{}` | Extra environment variables (string key-value pairs). |
| `hooks` | object | `{}` | Agent hooks in Claude Code settings.json format (see [Hooks](#hooks)). |
| `max_turns` | integer | none | Max conversation turns before auto-stop. |
| `working_dir` | string | top-level | Per-agent working directory override base (rarely needed). |

### Agent Definition

Each entry in the `agents` array defines one agent.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Agent name. Must be unique within the team. |
| `role` | string | No | `"orchestrator"` for team lead, or any custom string for workers. |
| `prompt` | string | No | Agent-specific instructions/goal. |
| `agent_type` | string | No | Override default CLI. |
| `model` | string | No | Override default model. |
| `capabilities` | object | No | Override default capabilities entirely (see [Capabilities](#capabilities)). |
| `flags` | string[] | No | Override default flags. |
| `env` | object | No | Merged with default env (agent wins on key conflict). |
| `hooks` | object | No | Merged with default hooks (agent entries appended per event). |
| `max_turns` | integer | No | Override default max_turns. |
| `working_dir` | string | No | Override working directory for this agent. |
| `cli_path` | string | No | Custom path to agent binary. |
| `reminders` | array | No | Optional reminders created for this member when a person launches the team (`kind`: `"every"`, `"daily"`, `"weekdays"`, or `"weekly"`; `at`: `"HH:mm"` or `"Mon 09:00"` for `"weekly"`; `every_minutes`: `15`, `30`, or `60`; optional `timezone`, defaulting to this computer's time zone; `text`: instruction). Capped at 5 per role and 20 per agent. Launching as an agent creates none. |

**The Orchestrator's grant.** A team the Operator launches starts with the agent with `role: "orchestrator"` as its Orchestrator seat and the grant on (Team settings > Orchestrator access): it may manage the team's agents within the limits, archive them (Stop), and, with **Orchestrator may set up resources** (on unless the Operator turns it off), set a resource's runner fact, prelude and cleanup line (task #27682, see resource-queue). A team an agent or a Hub user made starts with the grant off.

## Override Rules

| Field | Behavior | Rationale |
|-------|----------|-----------|
| `capabilities` | **Replaces** global | Partial merge of allow/deny lists creates confusing interactions. |
| `flags` | **Replaces** global | Flag conflicts (e.g. `--verbose` vs `--quiet`) are unresolvable via merge. |
| `env` | **Merges** with global (agent wins) | Env vars are independent key-value pairs; merge is safe. |
| `hooks` | **Merges** with global (appended per event) | Team-wide hooks should always fire; agent adds extras. |
| All other fields | **Replaces** global | Scalar values, no merge needed. |

## Capabilities

Capabilities use Coral's abstract capability system. They are translated to each agent CLI's native permission format at launch time. Coral does not add an enforcement layer of its own: an agent is restricted only as far as its CLI's own permissions restrict it.

The field name is `capabilities` (an object with `allow` and `deny` lists). An unknown key in the config is ignored — the config is parsed with standard JSON, which does not reject unknown fields — so a misspelled field name, or the old `permissions` / `permissions_preset` keys, which nothing reads, applies no restriction at all.

```json
{
  "capabilities": {
    "allow": ["file_read", "file_write", "shell"],
    "deny": []
  }
}
```

### Capability reference

| Capability | Description |
|------------|-------------|
| `file_read` | Read files, search, glob |
| `file_write` | Write and edit files |
| `shell` | Run arbitrary shell commands |
| `shell:<pattern>` | Run specific shell commands (e.g. `shell:npm *`, `shell:grep *`) |
| `web_access` | Fetch URLs, web search |
| `git_write` | Push, commit, branch, merge, rebase |
| `agent_spawn` | Spawn sub-agents |
| `notebook` | Edit Jupyter notebooks |

Coral grants no permission on its own. The dashboard's presets that use the message board list `shell:coral-board *`, which only Claude enforces (see below).

**One member from the command line.** `coral-agent launch` takes the same names: `--permission-mode` with a mode (`default`, `plan`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`), and `--allow` and `--deny` with a capability each, repeated for more:

```bash
coral-agent launch . --name "Reviewer" --board <board id> --permission-mode acceptEdits --allow file_read --allow "shell:npm *" --deny git_write
```

The mode is translated to the CLI's own flags at launch, as a team's mode is (Plan is `--sandbox read-only` for Codex and `--mode plan` for agy). A mode and the CLI's own permission flags together are refused. When an agent launches (an Orchestrator adding a member), the new agent can never do more than the launching agent: its mode at most as open as the agent's own, its `allow` entries only ones the agent has (a bare `shell` covers `shell:<pattern>`), and the agent's `deny` entries carried over. A wider ask is refused with the reason and nothing starts, so `bypassPermissions` works only when the launching agent runs in it itself. With no options the member gets the default mode, held to the launching agent's, and the launching agent's capabilities.

**Team roles (approved workers) and playbooks.** The same seven capability names apply to approved team workers (`capabilities: { allow, deny }` in **Agents > Workers** Tool permissions, up to 40 rules per list) and to playbook `team.capabilities` / `team.workers` entries. Launching a role via `coral-board worker launch` passes its capabilities through the same launch route, capped by the launching agent's own capabilities. When a team has `roles_only` enabled (set automatically when a playbook seeds roles, or toggled by the Operator in Team settings), agent callers can launch only approved workers via `coral-board worker launch` — ad-hoc `coral-agent launch` returns `403 team_roles_only`. In a repository playbook (`.coral/playbooks/<name>.yaml`), `team.capabilities` and inline `team.workers` may only narrow capabilities relative to the template (Coral's own playbooks folder may add them); `deny` rules apply even when a saved-template member had no stored capabilities. See [Playbooks](playbooks.md#models-capabilities-roles-and-roles_only).

### What each CLI enforces

Capabilities are translated to each CLI's own permissions at launch, and that is all the enforcement there is: Coral adds no permission layer. What each CLI keeps:

| agent_type | What is enforced |
|------------|------------------|
| `claude` | `allow` becomes pre-approvals and `deny` becomes deny rules in Claude Code's settings (`file_read` -> `Read`, `Glob`, `Grep`; `shell:npm *` -> `Bash(npm *)`). A tool that isn't allowed still runs after Claude asks, and in Bypass Permissions mode nothing asks, so `allow` restricts nothing; only `deny` blocks. The shipped Claude mode is Auto, whose checks remain active. In Auto Coral emits no `Bash(git ...)` preapprovals. `git_write`'s git patterns don't limit git while `shell` is allowed, and they match command prefixes only. |
| `codex` | Only a sandbox (`read-only`, `workspace-write`, or none) and whether it asks (`on-request`: the model decides, and sandboxed commands run without asking; `never`). Shell patterns and `deny` entries aren't enforced; a `deny` entry only changes the mode. Full capabilities keep Codex in its workspace-write sandbox; only explicit Bypass or Keep Full access leaves it. |
| `agy`, `gemini` | `agy 1.4.7 --help` offers `--mode accept-edits\|auto\|plan`, `--dangerously-skip-permissions`, and `--sandbox` (it has no `--approval-mode` flag; `internal/agent/agy.go` translates legacy `--approval-mode default\|plan\|auto_edit\|yolo` flags and never passes `--approval-mode` to `agy`). With no mode set, an agy, Antigravity or Gemini agent starts in agy's own `--mode auto` when `agy --help` lists it (and asks as usual when it does not); the skip flag is carried only by Bypass Permissions or a kept Full access. Coral's capability translation (`TranslateToAgyPermissions` in `internal/agent/permissions.go`, `internal/agent/agy.go`) maps capabilities to `--mode plan`, `--mode accept-edits`, or `--dangerously-skip-permissions` (and passes `--sandbox` when `AgyPermissions.Sandbox` is set). Shell patterns and `deny` entries aren't enforced; a `deny` entry only changes the mode, and with `shell` it gives `--mode accept-edits`, which approves edits without asking. (`gemini` launches the `agy` binary.) |

A permission mode the person set (the member's own, else the team's; "Default" is none) is always applied, and for Codex and Antigravity capabilities can only narrow it: Plan with Shell, Read, Write and Git Write stays read-only, and a read-only capability set stays read-only under Bypass Permissions. With no mode set, the capabilities decide. Capabilities never mean "no sandbox": Shell, Read, Write and Git Write with no `deny` is `workspace-write` and never asks; a Codex agent runs without a sandbox only in the Bypass Permissions mode or with a bypass flag typed.

**Default permission mode (#5836).** A Claude launch with no mode chosen (no `--permission-mode` or bypass flag, no saved `default_permission_mode`) starts in `--permission-mode auto`; the launch form, the team form and quick launch show Auto for Claude until another is picked, and a saved default is the person's choice for every agent type. Other CLIs start as they did: Codex's Auto, Don't ask and a Codex with no mode chosen all launch `--dangerously-bypass-approvals-and-sandbox` (full access: no sandbox, no approvals), so the agent never asks and can reach the localhost board (the dashboard's card says so: "Full access: no sandbox and no approvals, so it can reach Coral and run git."). When the computer's Codex requirements turn Full access off (an administrator's `/etc/codex/requirements.toml` or `managed_config.toml`, macOS managed preferences `com.openai.codex`, or a business plan's cloud requirements as Codex cached them; Windows: `%ProgramData%\OpenAI\Codex\requirements.toml`), such a launch, and a kept Full access, starts as `--approve-for-me` (Approve for me: the workspace-write sandbox, with Codex's own reviewer judging what would ask) instead of falling back to asking at every command, and the agent's Mode chip says "Full access is turned off on this computer, so Codex approves its own commands (Approve for me)." The chip also appears when Codex's own "disallowed by requirements" warning is on the agent's screen. Coral only reads these sources; it never edits Codex's config (task #26137); Antigravity (`agy 1.4.7 --help`) has `--mode accept-edits|auto|plan`, `--dangerously-skip-permissions` and `--sandbox`; when no mode is chosen Coral starts `agy` in `auto` (`--mode auto` when supported by the installed `agy`), maps Coral's `auto` to `--mode auto` (never swapping in the skip flag), maps `dontAsk` to `--mode plan`, and maps only `bypassPermissions` to `--dangerously-skip-permissions` (`appendAgyPermissionMode` in `internal/agent/agy.go`, `_getPermissionFlagsForAgentMode` in `pkg/frontend/static/permission_flags.js`); and Pi has none. A task run with `auto_accept` adds `--permission-mode auto` for Claude. Through Coral Hub the default applies only when the owner lets agents skip permission prompts ("Allow Hub auto-accept" on, and Launch mode, the rule an explicit `--permission-mode auto` meets); otherwise a Hub launch or team member with no mode asks (`default`). A restart, resume, wake or team reset restores the session's own mode and never gets the default.

**What a resume keeps (#14172).** A Resume (from All chats, or the Restart button on a question for an agent that was ended) starts the earlier chat again in its own folder with the permission mode it ran in, under its own name and team. It does not bring back the role's capabilities or Allow rules: those belong to the agent's stored settings, which Restart and Wake keep and a Resume of a chat does not have. An agent resumed this way asks again for what its role had pre-approved, so the person sets the mode (and, for Claude, what is allowed) as they would for a new agent.

The Getting started persona leaves capability-derived permission flags unset; the CLI and chosen permission mode keep their defaults. The other dashboard built-in presets start with read, write, shell, web and agent-spawn tools, with `git_write` off. Roles describe a prompt, not a permission: Every shipped preset offers **Apply the role's limits** to restore its role-specific tool choices; inspect the resulting tool list and permission mode. Saved personas and team templates retain their stored choices. Saved template members are not checked against the launching agent’s permission rank. **Keep Full access** allows an agent to give a child Bypass permissions; choose it only when that delegation is intended. These are the capability-derived flags (from `agent_presets.js`, pinned by `internal/agent/testdata/preset_enforcement.golden`); an explicit lower mode still wins:

| Preset | Codex | Antigravity |
|--------|-------|-------------|
| Getting started | `no capability flags` | `no capability flags` |
| Lead Developer | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| QA Engineer | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Orchestrator | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Frontend Dev | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Backend Dev | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| DevOps Engineer | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Security Reviewer | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Technical Writer | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Content Writer | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| SEO Strategist | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Design Director | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Research Analyst | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Writer & Editor | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |
| Scheduler & Planner | `--sandbox workspace-write -a never --search` | `--dangerously-skip-permissions` |

## Hooks

Hooks run shell commands at agent lifecycle events. They follow the Claude Code settings.json format. See [Hooks](hooks.md) for the full reference.

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "echo 'tool used'" }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "notify-team 'agent stopped'" }
        ]
      }
    ]
  }
}
```

### Supported Events

**Agent-native hooks:** For Claude, Coral injects hooks across 13 lifecycle events (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `Elicitation`, `ElicitationResult`, `PreCompact`, `Stop`, `StopFailure`, `Notification`, and `SessionEnd`) into Claude's `settings.json` (`internal/agent/claude.go`; `SubagentStop` is not injected). For Antigravity (`agy`), Coral writes `coral-hook-agentic-state --agy <event>` for `SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, and `Stop` into `<tmp>/coral_agyhooks_<session>_*/.agents/hooks.json` and passes the folder via `--add-dir` (`internal/agent/agy.go`, `cmd/coral-hook-agentic-state/main.go`). For Codex, Coral passes `coral-hook-agentic-state` for `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop` via `-c hooks.<Event>=...` (`internal/agent/codex.go`). User-defined `hooks` in team config are injected into Claude's `settings.json`.

**Coral-managed (all agents):** `StepComplete`, `StepFailed` -- these are fired by Coral's workflow runner after a step finishes. They work for Claude, Antigravity (`agy`), Codex, and shell steps.

**Workflow runner support for Stop:** For Antigravity and Codex workflow steps, user-defined `Stop` hooks are also fired by Coral's workflow runner after the step process exits, in addition to live session state hooks handled by `coral-hook-agentic-state`.

### Merge Behavior

Hooks defined in `defaults` apply to all agents. Per-agent hooks are **appended** per event (both fire). Coral system hooks (`coral-hook-session-start`, `coral-hook-task-sync`, `coral-hook-agentic-state`, `coral-hook-message-check` in Claude's `settings.json`, plus `coral-hook-agentic-state` in Antigravity's `--add-dir` `.agents/hooks.json` and Codex's `-c hooks.<Event>=...`) are always injected and cannot be overridden.

## Model Specification

The `model` field is vendor-specific and passed through to the agent CLI via `--model`:

| agent_type | Model examples |
|------------|---------------|
| `claude` | `opus`, `sonnet`, `haiku`, `claude-sonnet-4-6` |
| `agy` | `gemini-3.8-flash-high`, `gemini-3.8-flash-medium`, `gemini-3.1-pro-high`, `claude-sonnet-4-6` |
| `codex` | `o3`, `o4-mini`, `gpt-4.1` |

If `model` is omitted, the agent CLI uses its own default.

## Validation Rules

At launch time, the server validates:

1. `name` or `board_name` must be non-empty
2. `working_dir` must be non-empty and exist on disk
3. `agents` must contain at least one entry
4. Each agent must have a non-empty `name`
5. Agent names must be unique within the team
6. `agent_type` must be a registered type or empty (defaults to `"claude"`)
7. `capabilities`, if given, is an object with `allow` and `deny` string lists; the capability strings themselves are **not** validated — an unrecognised one is passed through to the agent CLI as-is rather than rejected
8. At most one agent should have `role: "orchestrator"` (warning, not error)

## API Endpoints


### Launch Team Inline

```
POST /api/sessions/launch-team
```

**Request Body:** Full team config JSON (same schema as a `.json` file).

### List Persisted Team Runs

```
GET /api/teams/all
```

This lists teams that have been launched and persisted in Coral's database; it is not a saved-config file API.

### Get Persisted Team Detail

```
GET /api/teams/detail/{name}
```

Coral does not expose an HTTP endpoint that saves a team definition to
`~/.coral/teams`. Write the JSON file there directly, import one with
`POST /api/teams/import`, or pass the full definition to the launch endpoint.

## Examples

### Minimal

Two agents with all defaults (Claude, no special capabilities):

```json
{
  "name": "quick-fix",
  "working_dir": "/home/user/project",
  "agents": [
    { "name": "Orchestrator", "role": "orchestrator", "prompt": "Fix the login bug" },
    { "name": "Developer", "prompt": "You fix bugs assigned by the Orchestrator" }
  ]
}
```

### With Defaults and Capabilities

```json
{
  "name": "api-team",
  "working_dir": "/home/user/api",
  "defaults": {
    "agent_type": "claude",
    "model": "sonnet",
    "capabilities": {
      "allow": ["file_read", "file_write", "shell", "git_write", "agent_spawn"]
    }
  },
  "agents": [
    {
      "name": "Orchestrator",
      "role": "orchestrator",
      "prompt": "Coordinate API development.",
      "model": "opus",
      "capabilities": {
        "allow": ["file_read", "file_write", "shell", "git_write", "agent_spawn", "web_access", "notebook"]
      }
    },
    {
      "name": "Backend Dev",
      "prompt": "Implement API endpoints and migrations."
    },
    {
      "name": "QA",
      "prompt": "Write tests and review code.",
      "capabilities": {
        "allow": ["file_read", "shell"]
      }
    }
  ]
}
```

### Heterogeneous Team

Mixed-vendor team with full customization:

```json
{
  "name": "full-stack-team",
  "working_dir": "/home/user/webapp",
  "defaults": {
    "agent_type": "claude",
    "model": "sonnet",
    "capabilities": {
      "allow": ["file_read", "file_write", "shell"],
      "deny": []
    },
    "env": {
      "NODE_ENV": "development",
      "LOG_LEVEL": "debug"
    }
  },
  "agents": [
    {
      "name": "Orchestrator",
      "role": "orchestrator",
      "prompt": "You coordinate the full-stack feature build.",
      "model": "opus",
      "capabilities": {
        "allow": ["file_read", "file_write", "shell", "git_write", "agent_spawn", "web_access", "notebook"]
      }
    },
    {
      "name": "Backend Dev",
      "prompt": "Implement API endpoints and database migrations.",
      "capabilities": {
        "allow": ["file_read", "file_write", "shell", "git_write", "agent_spawn"]
      }
    },
    {
      "name": "Frontend Dev",
      "prompt": "Build React components and pages.",
      "agent_type": "agy",
      "model": "gemini-3.8-flash-high",
      "capabilities": {
        "allow": ["file_read", "file_write", "shell:npm *", "shell:npx *", "web_access"]
      },
      "env": {
        "BROWSER": "none"
      }
    },
    {
      "name": "Security Reviewer",
      "prompt": "Audit all changes for OWASP top 10 vulnerabilities.",
      "capabilities": {
        "allow": ["file_read", "web_access"],
        "deny": ["file_write", "shell", "git_write"]
      },
      "hooks": {
        "PostToolUse": [
          {
            "matcher": "Grep",
            "hooks": [
              { "type": "command", "command": "log-security-search" }
            ]
          }
        ]
      }
    }
  ]
}
```

### With Hooks

```json
{
  "name": "monitored-team",
  "working_dir": "/home/user/project",
  "defaults": {
    "hooks": {
      "Stop": [
        {
          "hooks": [
            { "type": "command", "command": "notify-team 'agent stopped'" }
          ]
        }
      ]
    }
  },
  "agents": [
    {
      "name": "Orchestrator",
      "role": "orchestrator",
      "prompt": "Coordinate the team.",
      "hooks": {
        "PostToolUse": [
          {
            "matcher": "Bash",
            "hooks": [
              { "type": "command", "command": "log-command-usage" }
            ]
          }
        ]
      }
    },
    {
      "name": "Developer",
      "prompt": "Implement features."
    }
  ]
}
```

The Orchestrator agent gets both the global `Stop` hook and its own `PostToolUse` hook (merged). The Developer agent gets only the global `Stop` hook.

## Resolution Algorithm

When launching an agent, the effective configuration is resolved as:

1. Start with `defaults` (or empty if no defaults block)
2. For each field the agent defines:
   - `capabilities`: **replace** global
   - `flags`: **replace** global
   - `env`: **merge** with global (agent values win on key conflict)
   - `hooks`: **merge** with global (agent entries appended per event)
   - All other fields: **replace** global
3. Inject Coral system hooks (always added, never overridden)
4. Translate capabilities to agent-native format
5. Build launch command
