# Coral API Reference

Coral exposes a REST API over HTTP. All endpoints are prefixed with `/api/` unless noted otherwise.

**Authentication:** Every request needs a credential, including from this computer ([strict local auth](auth.md#strict-local-auth-the-default), the default since #3936): agents' tools send their session token automatically, the dashboard signs in (open it from the app or tray, or run `coral open`), the `coral` command line signs its requests, and a script sends the API key (`Authorization: Bearer <key>` or `X-API-Key` header; `coral api-key` prints it). Start Coral with `--strict-local-auth=false` to turn this off for requests from this computer (weaker); a dev build also honours `CORAL_STRICT_LOCAL_AUTH=0`, but a release build ignores that variable. See [auth.md](auth.md).


## Reading these docs as an agent

Run `coral-agent docs` to list the topics, `coral-agent docs <topic>` to read one (for example `coral-agent docs board`), and `coral-agent docs all` to print everything. The command sends your session token, so it works under strict local auth and from inside a sandbox that can run Coral's own tools; a plain `curl` of `/api/agent-docs` has no credential and is refused. The Docs tab in the dashboard has a **Copy docs line for agents** button that copies this instruction for a user to paste to an agent.

Start with the two overviews: `coral-board help overview` (talking, questions to the Operator, tasks and goals, reviews and the merge queue, agents, resources, the health check, search, artifacts, cross-team, reminders, automation, settings, glossary) and `coral-agent help overview` (your own tasks, launch, artifacts, history search, notify and ask, skills, docs, ui panels, checks). Each line ends with the command that opens its page (`coral-board help <area>`, `coral-agent help <area>`): what the area is for, its commands with one example each, the key rules, and a `more:` line naming the guide below.

## API Documentation

### Sessions & Real-Time
- [Sessions](sessions.md) — Live session management, sleep / wake / archive, input (`/send`, `/keys`), file browsing, git info
- [Session History](session-history.md) — Historical session data, notes, events, tags, and the live chat transcript (paged by `before`)
- [WebSockets](websockets.md) — Real-time terminal and event streams, immediate updates on state changes, notifications

### Getting Started
- [How do I...?](how-do-i.md) — Click-by-click answers: add a team member, change the default model, open Coral on your phone, put a team to sleep
- [Key concepts](key-concepts.md) — Plain definitions of Goal, Task, Done when, Operator, and Team
- [Glossary](glossary.md) — Short reference of Coral terms and roles
- [Chief: a user guide](chief-guide.md) — The one agent you talk to from your phone: set it up in Settings > Teams and Chief, the `/chief` page, how a request reaches the dev team and how answers and approvals come back
- [Chief: the Operator's front agent](chief.md) — How the Chief agent relays requests, decisions, and approvals between the Operator and the team
- [Custom checks](custom_checks.md) — `coral-board health check`: a script Coral runs on a schedule for a team and says what it prints to one member; the Operator approves the exact script (SHA-256, arguments, folder, who it runs as, may-write) with one click in Needs you; what a script may print and call; four examples
- [Reminders](reminders.md) — `coral-board remind`: a note Coral types to an agent at a time, kept open until the agent says it is done; who may set, read and cancel one, and what happens to a one-time reminder missed while the computer is off
- [Quickstart](quickstart.md) — Install, launch your first agent, and get a committed change
- [Run Coral on a server](server.md) — Headless Linux install: service user, systemd unit, headless password, agent CLIs, and remote access (Coral Hub, tunnel, or nginx TLS proxy)
- [Worked procedures](worked-demos.md) — Multi-agent coordination scenarios run end to end, with real output
- [Using the Dashboard](using-the-dashboard.md) — Task-oriented: model and thinking level and the chat-bar chip, Cost by thinking level, the team health monitor, the agent list's Group and filter panel, the sectioned dialogs, image thumbnails
- [Hooks for tools that drive Coral's page](ui-hooks.md) — `window.__coralReady` (its parts and ordering guarantees) and `data-coral-hook`, for Coral Hub's scripts and other tools
- [Troubleshooting](troubleshooting.md) — Observed failure modes and their causes, profiling, isolated test servers

### Automation
- [Playbooks](playbooks.md) — Declarative automation bundles: event triggers, rules, and one-member templates
- [Workflow Quickstart](workflow-quickstart.md) — Build your first workflow in 5 minutes
- [Workflow Builder](workflow-builder.md) — Authoring workflows interactively with an agent or in the dashboard editor
- [Workflows](workflows.md) — Multi-step workflow definitions and execution (the Operator's: an agent's token is refused, reads included)
- [Scheduled Jobs](scheduled-jobs.md) — Cron-based scheduled job management (the Operator's: an agent's token is refused, reads included)
- [Jobs](jobs.md) — One-shot agent execution

### Collaboration
- [Agent UI](agent-ui.md) — publish interactive sidebar panels and read user responses
- [Personal Tasks](agent-tasks.md) — `coral-agent task` commands, HTTP API, and migration
- [Skills](skills.md) — Find and read the Agent Skills the Operator approved (`coral-agent skills search|get|list`); their text is outside text, not instruction
- [Artifacts](artifacts.md) — Publish files and reports to the Artifacts tabs; show the user files as `coral://` links, never local paths
- [Task Workflows](task-workflows.md) — Dependencies, Build → Test → Release, artifacts, retries, and default instructions
- [Recover a task awaiting completion review](completion-review.md) — How `submit-review`, review recovery, and handoff work for tasks in review
- [Coordination Efficiency Reporting](coordination-reporting.md) — Efficiency metrics, task cycle times, and send-back reporting
- [Merge queue](merge-queue.md) — Attach patches to tasks, approval of exact digests, `coral-board queue`, send-back, mark-landed
- [Merges view](merges-view.md) — The Operator-requested, Coral-wide merge queue and its Merges view: `coral-board merges queues|show|create|edit` (create/edit: the Operator or an Orchestrator, only when the Operator asked)
- [Resource queue](resource-queue.md) — Claim a slot of a shared machine (this one or a remote one) and wait your turn: `coral-board resource claim|release|renew|list|info` (read `info` first: what each machine is for and how it is doing); the Orchestrator defines and reorders
- [Message Board](board.md) — Multi-agent message board, subscriptions, groups, board status/routing, board tasks
- [Cross-team Messaging](cross-team.md) — Orchestrator-to-Orchestrator messages between teams (`coral-board send`): Coral Hub team links grant permission; messaging and file switches are on by default as kill switches, while local and legacy paths need explicit opt-ins
- [Notifications](notifications.md) — Push toast and alert notifications to the Coral UI
- [Saved messages](saved-messages.md) — The Operator's bookmarks on chat and board messages (`/api/saved`), the stable message key, jump back to a message

### Configuration
- [Multi-Server Hub](hub.md) — Register remote Coral servers, merged agent list, proxy and remote launch, Coral Hub tunnel refusals, versions
- [Settings & System](settings-system.md) — App settings, status, CLI checks, network info
- [What Coral Stores](what-coral-stores.md) — What Coral keeps on this computer, for how long, whether it is cleaned of secrets, where to change it, what reaches Coral Hub
- [Teams](teams.md) — Team lifecycle management, members, and resurrection
- [Team Configuration](team-config.md) — Agent team configuration (agent.json schema)
- [Hooks](hooks.md) — Per-agent and per-step hook configuration (lifecycle events, cross-agent support)

### Customization
- [Themes](themes.md) — Theme CRUD, import/export, LLM-powered generation
- [Templates](templates.md) — Agent and command templates from GitHub
- [Views](views.md) — Custom dashboard views/tabs

### Privacy
- [Telemetry](telemetry.md) — Every event Coral sends, what it never collects, and the Usage analytics switch in Settings that turns them off
- [What the redactor recognises](redaction.md) — The rules that hide tokens from Coral Hub viewers, the keyword rules, and every entropy threshold

### Observability
- [Token Usage](token-usage.md) — Recorded usage, summaries, turns, time series, teams, and branches

### Auth
- [Authentication](auth.md) — API key management, session auth, auth status

## Quick Reference

### Health & System
| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/health` | Health check (`status`, `version`, `hub`, `instance_id`, and runtime/Hub status fields) |
| `GET` | `/api/system/status` | System status (version, uptime, sessions) |
| `GET` | `/api/system/update-check` | Check for new Coral versions (on the update channel set by `update_channel`) |
| `GET` | `/api/system/cli-check` | Check installed CLI tools |
| `GET` | `/api/system/qr` | QR code for remote access URL |
| `GET` | `/api/system/network-info` | Network interfaces and IPs |

### Themes (7 endpoints)
| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/themes` | List all themes |
| `GET` | `/api/themes/variables` | Get CSS variable definitions |
| `GET` | `/api/themes/{name}` | Get a theme |
| `PUT` | `/api/themes/{name}` | Create/update a theme |
| `DELETE` | `/api/themes/{name}` | Delete a theme |
| `POST` | `/api/themes/import` | Import theme from JSON file |
| `POST` | `/api/themes/generate` | Generate theme with LLM |

### Templates (6 endpoints)
| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/templates/agents` | List agent categories |
| `GET` | `/api/templates/agents/{category}` | List agents in category |
| `GET` | `/api/templates/agents/{category}/{name}` | Get agent template |
| `GET` | `/api/templates/commands` | List command categories |
| `GET` | `/api/templates/commands/{category}` | List commands in category |
| `GET` | `/api/templates/commands/{category}/{name}` | Get command template |

### Views (5 endpoints)
| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/views` | List all views |
| `POST` | `/api/views` | Create a view |
| `GET` | `/api/views/{id}` | Get a view |
| `PUT` | `/api/views/{id}` | Update a view |
| `DELETE` | `/api/views/{id}` | Delete a view |

### Authentication (6 endpoints)
| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/auth` | Auth page (HTML) |
| `POST` | `/auth/key` | Validate API key |
| `POST` | `/auth/logout` | Sign out (end this session, clear the cookie) |
| `GET` | `/api/system/api-key` | Get API key (localhost only) |
| `POST` | `/api/system/api-key/regenerate` | Regenerate API key, ending every session (localhost only) |
| `GET` | `/api/system/auth-status` | Get auth status |
