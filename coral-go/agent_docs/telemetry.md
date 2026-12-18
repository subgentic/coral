# Telemetry

Coral sends a fixed set of product usage events to help identify startup and agent-launch problems, and only after the person says yes. Until then nothing is sent: the dashboard asks once per install with a strip at the foot of the screen (**Share usage stats** or **No thanks**), and the answer is saved as `telemetry_consent` (`yes` or `no`; unset is not asked yet and sends nothing). **Settings → Security and privacy → Usage analytics** gives or withdraws the same answer, and a withdrawal stops outgoing analytics immediately. An install that had turned the older switch off (`telemetry_enabled` saved off) keeps that as no and is never asked; writing `telemetry_enabled` off still saves no, but writing it on is not a yes. Builds without an injected analytics key send nothing. Remote access is a separate setting.

Set `CORAL_TELEMETRY_DISABLED=1` before starting Coral to suppress analytics regardless of the saved setting. Release verification and frontend test runners use this override. No PostHog browser SDK, session replay, or automatic page-content capture is installed.

## Events

The runtime disclosure is generated from `internal/tracking/events.go`. New funnel events use schema version 3; the update events and `upgrade`'s `from_version` are schema version 4; the new-user funnel events (`eula_accepted`, `dashboard_signed_in`, `first_message_sent`, `first_agent_reply`) are schema version 5; the step-by-step funnel (`funnel_*`), the common funnel properties and `first_prompt_submitted`'s wider `source` are schema version 6.

| Event | Meaning | Additional properties |
|---|---|---|
| `install` | First tracked startup for this data directory | — |
| `upgrade` | First tracked startup after the version changes | `from_version` (the version that last ran on this install, a release number only) |
| `update_notice_shown` | The dashboard's update toast or the tray's notification showed that a newer release exists. Once per install, release and place, and only for the release this server's own update check offered (the dashboard cannot name another); an install remembers at most 20 such events. It says the notice was shown, not that anyone updated: that is separate from the updater's installation state | `to_version` (a release number), `source` (`dashboard` or `tray`), `channel` (`approved` or `agentic`) |
| `update_offer_opened` | The person opened the release page the notice offers (the toast's Download link, or the tray's Check for Updates). Once per install, release and place. It says a page was opened, not that anything was installed | `to_version`, `source`, `channel`, `method` (`download_link`) |
| `app_opened` | Coral process startup; not proof that a dashboard loaded | — |
| `installation_active_week` | This install ran Coral during an ISO week (UTC). Sent at most once per install per week: at startup, and the first time that week the dashboard is open for a day, an agent or team is launched, or a task is completed (so a Coral that runs for weeks counts every week it is used) | — |
| `session_launched` | Individual launch handler created/submitted the agent process | — |
| `team_launched` | Team launch with at least one member started | `agent_count`, `requested_agents`, `started_agents`, `failed_agents` |
| `prerequisite_check` | Coral checked tmux or a supported agent CLI prerequisite: whether it is installed and, for Claude, Codex, and Pi, whether it is signed in | `tool`, `status`, `source` |
| `launch_requested` | Server received an individual or team launch attempt | `kind`, `attempt_id`, `provider`, `backend`, `requested_agents`, `resume` |
| `launch_result` | Result of that attempt; success, failure, or partial team success. `failure_category` `provider_missing` is a CLI that was not found; `provider_unrunnable` is a CLI path set in Settings that cannot be run. A CLI that is installed but signed out is not a launch failure: `prerequisite_check` counts it. `home_folder_asked` and `disclosure_asked` are questions the dashboard asked before anything started (the home folder, the first-launch notice): they are recorded here and are not the funnel's failed launch. `invalid_request` is split so the funnel can tell the refusals apart: `workdir_missing` (no working directory named), `team_access_off`, `name_taken`, `invalid_model` (a model or thinking level that is not valid), `outside_team` (a folder outside the team's folders), `agent_type_invalid`, `member_unnamed` (a team member with no name, skipped), `board_refused` (board not found, name ambiguous, or an agent not allowed on it), `name_reserved`, `hub_skip_refused`, `keep_full_refused`, `capability_refused` (an agent asking for more than it may grant), `skills_invalid`, `team_incomplete` (a team request with no board name or no agents); an agent launch over the limit is `limit_reached` and a model Pi does not list is `invalid_model`; `invalid_request` keeps every other bad request. A failure of category `internal` also carries `error_class`, one fixed value (`settings_unreadable`, `cli_untrusted_mount`, `cli_wrong_binary`, `cli_path_invalid`, `model_mismatch`, `launch_files`, `terminal_start`, `env_empty`, `other`), never the error's text, a path or a name | Request properties plus `outcome`, `failure_category`, `duration_ms`, `started_agents`, `failed_agents` |
| `dashboard_ready` | A dashboard page completed initialization, loaded/rendered sessions, and observed server startup completion | `page_id` |
| `dashboard_failed` | An observed dashboard initialization or initial-fetch failure | `code` |
| `dashboard_active_day` | An initialized dashboard was visible during a UTC date | — |
| `prompt_submit_requested` | First composer submission intent, covering both HTTP and WebSocket paths | `source` |
| `first_prompt_submitted` | Once ever: the first message a person sent to an agent, by any way (the same moment as `first_message_sent`; until schema 6 it counted only the HTTP send). It says a message went, never what it said | `source` (`composer_http`, `composer_ws`, `terminal`, `launch_prompt`) |
| `eula_accepted` | Once ever, when Coral starts after the Terms of Service were accepted (Coral's terms dialog in the app or in a terminal, the Windows installer's acceptance recorded as this version's, or the Coral Hub confirming this version as the machine enrolled), and only after the saved Usage analytics choice has been read: an opted-out install sends nothing. Never sent before acceptance | `source` (`dialog`, `legacy`, `hub`) |
| `dashboard_signed_in` | Once ever: the first dashboard sign-in on this computer | `via` (`app`, `link`, `key`, `password`: the kind of sign-in, never the credential) |
| `first_message_sent` | Once ever: the first message a person sent to an agent, from the dashboard composer over HTTP or the terminal socket, typed in the terminal view, or as a launch prompt. It says a message went, never what it said | `via` (`composer_http`, `composer_ws`, `terminal`, `launch_prompt`) |
| `first_agent_reply` | Once ever for a turn that ended normally: the first time an agent's turn ended after a person's message (and once for a turn that ended in an error, if that happened before any ended normally). A turn is tied to the message by the server (a person's dashboard send, a terminal Enter or a launch prompt, then the agent's next stop for that session), never by reading either text | `provider` (`claude`, `codex`, `gemini`, `other`), `seconds_to_reply` (whole seconds, 0 to 3600; a longer wait sends nothing), `outcome` (`ok`, `error`) |
| `task_completed` | A board task completion accepted by the completion route | `outcome` |
| `first_agent_launched` | First individual launch | — |
| `first_team_launched` | First team launch with a successful member | `agent_count` |
| `first_task_completed` | First task marked complete, including a failed outcome | `outcome` |
| `first_task_succeeded` | First task completed with a successful outcome | — |
| `returned_24h` | First tracked process startup more than 24 hours after the first tracked open | — |

Weekly active installs are the distinct `distinct_id`s with `installation_active_week` in a week. `app_opened` alone cannot give that (a Coral that stays up for weeks sends it once, at startup) and `dashboard_active_day` alone cannot either (it needs the dashboard open, so an install driven from the CLI never sends it). `installation_active_week` is deduplicated like `dashboard_active_day`: the week is recorded as sent only after the service accepts the event, under an event UUID that is stable for the install and week, and an opt-out does not use the week up. It carries the standard properties only.

Launch completion does not prove provider authentication, model readiness, or a response. `first_prompt_submitted` and `first_message_sent` are sent when the agent's terminal accepted a person's message, by any way. `prompt_submit_requested` measures intent, not delivery. `first_agent_reply` (schema 5) is not read from the transcript: the server marks the session when a person's message reaches the agent and counts the first stop event after it. `seconds_to_reply` includes any wait for the person to answer a permission box; a message that waits behind a running turn is measured from the send. A turn that ends in an error is `outcome: error`, so a failed turn is never counted as a reply that worked.

`dashboard_ready` counts page loads, not users. Active-day records are deduplicated for the installation and UTC date, including multiple tabs. The legacy `returned_24h` event measures restarts; use dashboard activity for engagement and retention. An observed failure may precede recovery and a ready event. Missing events alone do not prove abandonment or a crash.

Update telemetry (#5952): the update check itself (an anonymous request to GitHub, cached for an hour and shared by the dashboard, the tray and the server) is not analytics and is not affected by the Usage analytics setting; the two update events are analytics and are covered by it: with it off nothing is sent and nothing is remembered. Versions are release numbers by a strict pattern (digits.digits.digits with an optional short suffix such as `-beta`); a development build's version or any other shape is never sent. Nothing about the update (URLs, paths, errors, package names) is sent. An update that happened outside Coral (a package manager, a downloaded installer) shows only as the next `upgrade`, with `from_version`.

## The step-by-step funnel (schema 6)

One event per step from the first start to a first finished task, each sent at most once per install (`funnel_cli_detected`, `funnel_agent_ready` and `funnel_welcome_done` once per value), so a drop-off can be placed on one step. Every funnel step, and the earlier one-time steps `eula_accepted`, `dashboard_signed_in`, `first_agent_launched`, `first_prompt_submitted`, `first_message_sent`, `first_agent_reply` and `first_task_completed`, also carries `backend` (`pty`, `tmux` or `unknown`) and `secs_since_install` (whole seconds since Coral first opened on this install, up to 30 days). Every value is chosen by Coral from a closed list or is a bounded number: never a path, a name, an address, a prompt, screen text or an error message.

Steps that can come before the Terms are accepted or the analytics setting is read (`funnel_app_started`, `funnel_startup_failed`, `funnel_eula_shown`, `funnel_eula_declined`, `funnel_dashboard_open`) are held on this computer, as the step's value and its time only, in the data folder's `.milestones.json`. They are sent, with the time they happened, once the current Terms are accepted and analytics is on; if analytics is off then, they are deleted, so a later switch-on never sends them. A decline that is never followed by acceptance is never sent.

| Event | Meaning | Additional properties |
|---|---|---|
| `funnel_app_started` | The first start of a Coral program on this install (held until consent) | `source` (`cli`, `tray`, `launcher`, `installer_launch`) |
| `funnel_startup_failed` | The first start that failed, sent at a later good start (held) | `class` (`port_in_use`, `permission_denied`, `other`: from the error's type, never its text) |
| `funnel_eula_shown` | The Terms were shown (held) | `surface` (`app_dialog`, `terminal`) |
| `funnel_eula_declined` | The Terms were declined; sent only if they are accepted later (held) | `surface` |
| `funnel_dashboard_open` | What the first start did about opening the dashboard (held) | `result` (`opened`, `native_window`, `native_window_fallback_browser`, `printed_no_display` (the link was printed: no display, or no browser opener started), `skipped_no_browser_flag`, `background_start`, `server_not_running`) |
| `funnel_signin_page_shown` | The sign-in page was served to a browser that was not signed in. Any request for the page counts, a program on this computer or a scan from the network included: it says someone reached the page, not who | `page` (`setup`, `create`, `signin`); nothing of the request |
| `funnel_signin_link_refused` | A sign-in link was refused | `class` (`used_or_expired`, `other_user`) |
| `funnel_dashboard_loaded` | The first dashboard page finished loading (sent by the server when the page reports `dashboard_ready`) | — |
| `funnel_dashboard_stalled` | The first start tried to open the dashboard and, 180 s later, no dashboard page had loaded or reported a failure. Sent by the server (the page cannot say it), once ever, only after the Terms are accepted and with analytics on. If Coral is closed before the 180 s nothing is sent | `reason` (`not_opened`: nothing was opened; `opened_not_served`: a browser was asked to open and no dashboard page was requested; `window_no_page`: the Coral window started and no page was requested; `served_not_ready`: a dashboard or sign-in page was requested but never reported ready or failed; a requested page wins over how it was opened), `backend`, `secs_since_install` |
| `funnel_dashboard_load_failed` | The first dashboard page that could not load its agents or status | `code` (a `dashboard_failed` code, or `other`) |
| `funnel_welcome_shown` | The new-install welcome items were on when the dashboard first loaded | — |
| `funnel_welcome_done` | A welcome item done, read or dismissed (once per item), or all of them closed | `step` (`welcome`, `agent`, `team`, `connect`, `asks`, `all_closed`) |
| `funnel_cli_detected` | Which agent tools this computer has installed, found by Coral's own lookup (nothing is run) when the dashboard first loads; once per tool | `tool` (`claude`, `codex`, `gemini`, `pi`), `status` (`found`, `not_found`, `unrunnable`); never a path or a version |
| `funnel_launch_dialog_opened` | The launch dialog was opened | — |
| `funnel_launch_clicked` | The first launch of an agent or a team was asked for | `kind`, `provider` |
| `funnel_launch_failed` | The first launch that failed, never a question the dashboard asked (`home_folder_asked`, `disclosure_asked`) | `kind`, `provider`, `failure_category` (the `launch_result` list) |
| `funnel_agent_first_output` | An agent's terminal was first seen to have written something (the dashboard's agent list reads it, on either terminal backend) | `provider` (`claude`, `codex`, `gemini` for the Gemini family's CLI, `pi`, `other`), `secs_since_launch` (0 to 3600) |
| `funnel_agent_ready` | What a new agent was first seen doing, once per state: ready for a message, or held by a question its tool asks at launch | `provider`, `state` (`ready`, `waiting_trust`, `waiting_signin`, `waiting_other_prompt`, `not_started`, `exited_early`), `secs_since_launch`; never anything on its screen |

## The Inbox (schema 6)

How the Inbox is used, from the server's side: what was waiting when it was opened and what a person did with it. Each value is chosen by Coral from a closed list or is a bounded number; nothing of an item (its id, title or text, or an agent, board, task or file name) is sent. Only a person's own action counts: an agent's tool, a script or a session token sends nothing. At most 50 events per kind and action and 200 inbox events in all are sent per install per UTC day; past that an action is counted (in the data folder's `.inbox_day.json`, counts and a date only) but not sent.

| Event | Meaning | Additional properties |
|---|---|---|
| `inbox_opened` | The Inbox was opened, at most once per UTC day. The dashboard names the event and nothing else; the server counts what waits (the needs-you read) | `waiting` (`0`, `1-2`, `3-5`, `6+`) |
| `inbox_waiting` | With `inbox_opened`: one event per kind of item that was waiting | `kind` (`agent_wait`, `review`, `run`, `proposal`, `goal_done`, `skill`, `ask`, `wait`, `unrecorded`), `waiting` |
| `inbox_item_actioned` | A person acted on an Inbox item, sent by the handler that did it | `kind`; `sub_kind` (an agent's wait: `permission`, `question`, `plan`, `login`, `other`); `action` (`answer`, `dismiss`, `approve`, `changes`, `deny`, `ignore`, `save`, `unsave`, `seen`, `reject`, `close`, `hide`, `button`, `record`); `surface` (`inbox`, `chat`, `other`: the page's word, mapped through this list); `secs_to_action` (whole seconds from when the item began, by the server's own record, 0 to 7 days; left out when unknown) |

## Prerequisite setup observations

`prerequisite_check` reports `tmux`, `claude`, `codex`, or `pi` with a controlled availability status and check source. Repeated identical observations are deduplicated within a server run. Explicit CLI rechecks use `cli_recheck`, the Settings dialog's account Check uses `settings_check`; ordinary checks use `cli_check`, and tmux discovery in server status uses `system_status`. Custom binary paths are not recorded in this event.

Claude, Codex, and Pi also report `signed_in` or `signed_out` (source `launch_probe`), only when the CLI's own non-interactive status command gives a clear answer, and only where Coral already runs that command (the first launch, background jobs, and a person's Check again). Coral reads one fact from the answer, signed in or not, and discards the rest before the event is built; the CLI's output is never logged or sent. A CLI that errors, times out, or answers in a form Coral cannot read reports nothing: a slow start is not a signed-out user. Antigravity has no such command and reports no sign-in status.

For tmux, `available` means discovery found an executable; `missing` means discovery did not find one. Routine discovery is cached for 30 seconds; an explicit recheck bypasses the cache. Claude/Codex checks also report `probe_failed` or `timeout` if the discovered executable's version check fails. Version checks have a three-second deadline and retain at most 8 KiB of stdout. The existing API `found` field stays true when discovery succeeds, even if the probe fails. No executable path, version output, command, or raw error is sent as analytics.

These observations identify missing prerequisites and later availability. Coral currently provides installation instructions and does not execute these installers. A missing executable is not proof that an installation command failed, and an available executable does not prove provider authentication: that is what `signed_in` and `signed_out` add for Claude and Codex. Installer exit codes and failures before Coral starts remain unobserved.

## Properties and identifiers

Every event carries `version`, `edition`, `os`, `arch`, `platform` (the operating system family: `darwin`, `windows`, `linux`, or `wsl2` when Linux runs under WSL2), `schema_version`, `run_id`, and `entrypoint`. The process run ID is random and changes on restart. Entrypoint is a controlled value distinguishing the server, tray, launcher, or unknown entrypoint. Launch attempt IDs correlate requests and outcomes; dashboard page IDs distinguish page loads. These are analytics IDs, not agent session IDs, task IDs, or board identifiers.

### Test sink

For tests only, a `-tags dev` build reads `CORAL_TELEMETRY_TEST_SINK=<url>`: it gives that server a dummy key and sends its events to the local capture endpoint at that URL. The code is in a `//go:build dev` file; `TestDefaultBuildHasNoTestSinkSeam` fails if a default-tags build contains the variable's name, so a release binary cannot be redirected.

Events use a random installation UUID stored in `<coralDir>/.install_id`. This identifies a data directory, not necessarily a person. It is not derived from hardware, hostname, username, or email. Deleting it changes the analytics identity. In **Settings → Security and privacy → Usage analytics**, copy the **Install ID** and send it with a deletion request. Viewing or copying it does not create or change the ID, and an existing ID stays available when analytics is off. If no ID has been created, Settings says so.

Event properties are validated against per-event schemas. Provider, backend, outcome, and failure codes use controlled values; counts and durations are bounded and typed. Unknown properties and invalid values are dropped. Unknown event names are not emitted.

## Never collected

Event payloads do not include:

- Your prompts or source code.
- Repository, branch, and file names or paths.
- Agent output or transcripts.
- Raw error messages or executed commands.
- Your name or email address.
- Passwords or API keys.

These statements describe Coral's event payloads: they never carry code, prompts, or work content. The analytics service receives the source IP of incoming events and derives an approximate location from it; IP-derived location is not part of Coral's payloads.

## Controls and delivery

The runtime opt-out, missing build key, and environment override suppress outgoing events. Startup suppresses telemetry when privacy settings cannot be read. Disabling telemetry does not disable local product milestone state used by the UI.

Tracking is asynchronous and must not block a launch or turn a product operation into a failure. Delivery retries are bounded. Retries of the same delivery retain event identity and timestamp; a remote timeout can still make receipt uncertain. Do not assume exactly-once ingestion. See [PostHog event deduplication](https://github.com/PostHog/posthog.com/blob/master/contents/docs/data/events.mdx) for the service's eventual deduplication contract.

One-time product milestones and confirmed analytics delivery are separate. Reaching a milestone while opted out or without a key must not mark it sent. Events suppressed by opt-out are not saved as an outbound replay queue. A later occurrence while enabled can qualify again if analytics delivery has not been confirmed. State is kept in `<coralDir>/.milestones.json`. Pending enabled milestones retain their original timestamp and allowlisted properties for a later trigger to retry; opting out clears these pending snapshots. This is not a background outbox.

Delivery failures are recorded locally in `<coralDir>/tracking-failures.log`, capped at 64 KB. This diagnostic file is not uploaded as analytics.

## Browser endpoint

`POST /api/tracking/event` accepts only browser-observed events: dashboard readiness/activity/failure, composer submission intent, the update notice and offer, `inbox_opened`, and `funnel_launch_dialog_opened` (whose properties are dropped: the server sends the step with its own). The page's `dashboard_ready` and `dashboard_failed` also make the server send `funnel_dashboard_loaded` and `funnel_dashboard_load_failed`, with a code the server takes from its own list (anything else is `other`), never the page's word as it came. Server launch/task events and confirmed-send milestones cannot be submitted through this endpoint.

For example:

```json
{
  "event": "dashboard_failed",
  "props": { "code": "sessions_fetch_http" }
}
```

Allowed dashboard failure codes identify sessions/status HTTP, network, or invalid-response failures and initialization failure. They do not contain response bodies, URLs, or exception messages. The endpoint validates properties and applies bounded deduplication/rate limits for dashboard reports. `{ "ok": true }` acknowledges processing, not PostHog receipt.

## Disclosure API

`GET /api/system/telemetry` returns the event descriptions, standard properties, never-collected list, disclosure acknowledgment, and display paths for local telemetry state. For the Operator, it also returns the existing `install_id` and its availability; agent requests do not receive the ID. It separately discloses the analytics service's IP-derived approximate location. Its `enabled` field describes whether the build has a project key; it is not confirmation of network delivery. Read privacy settings and the environment override when determining effective collection.

`POST /api/system/telemetry/acknowledge` records that the disclosure was seen. Acknowledging the disclosure is separate from the usage analytics setting.

## Measurement limits

A failure before the executable starts, such as a missing host loader library, cannot self-report through this instrumentation. A JavaScript bundle that never loads cannot run the dashboard helper. Readiness and response observations should be added only after reliable provider/session correlation exists.

Use schema/version cohorts when comparing historical events. In particular, earlier team counts included attempted members that failed, and historical first task completion events had no outcome. Keep test traffic separate and retain incomplete observation windows when interpreting funnels.

The baseline analysis, dashboard definitions and remaining blind spots are kept in the team's internal notes.
