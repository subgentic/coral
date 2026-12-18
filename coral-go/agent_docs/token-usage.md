# Token Usage API

Read token and cost records captured by Coral's agent usage hooks.

## Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/token-usage` | One page of session records (newest activity first) plus totals and a per-agent sum: `limit` (1 to 50, default 50) and `cursor` (the last answer's `next_cursor`); filters: `session_id`, `board_name`, `team_id`, `since`. |
| `GET` | `/api/token-usage/summary` | Totals grouped by agent type, agent, model and thinking level (`by_agent_type`, `by_agent`, `by_model`, `by_thinking`); optional `since`. `by_thinking` is kept by UTC hour, so a `since` inside an hour includes the whole hour. |
| `GET` | `/api/token-usage/turns` | All-agent turn usage rows (Operator only; refused to agent tokens with 403 `forbidden_for_agent`). |
| `GET` | `/api/token-usage/session/{sessionID}/turns` | Per-turn and cumulative cost for a session. |
| `GET` | `/api/token-usage/timeseries` | Bucketed cost and tokens; `interval` accepts `5m`, `1h`, `1d`, or `1w` and defaults to `1h` for a range of up to 7 days and to `1d` for a longer one (no `since` is all history, so `1d`); optional `since`, `until`, `from`, `to`, `board`, `team`, `group_by`. |
| `GET` | `/api/token-usage/by-team` | Usage grouped by board/team; optional `since`. |
| `GET` | `/api/token-usage/by-branch` | Usage grouped by repository branch; optional `since` and exact `branch`. |
| `GET` | `/api/analytics/limit-waits` | Limit waits per agent and day for the Analytics Overview page's **Limit waits** card: `days` (1 to 90, default 7) and optional `team` (board name). Operator only on this computer (403 for an agent token; not served through Coral Hub). Returns `{days_asked, team, generated_at, tracking, totals: {waits, at_reset, early}, rows: [{agent, day, waits, at_reset, early}], waiting, teams}` using this computer's local day. |

An agent's session token is refused with 403 `forbidden_for_agent` on `GET /api/token-usage` (the all-session list), `GET /api/token-usage/by-branch`, and `GET /api/token-usage/turns` (all-agent turns). `GET /api/token-usage/session/{sessionID}/turns` is limited to the agent's own session and sessions on its board; a session on another board or an unknown session returns 403 `forbidden_other_session`. The `summary` and `timeseries` routes are available to agent tokens, and `summary` omits the cross-board `by_agent` rows.

`since` is an RFC 3339 timestamp. Monetary values are USD. The list endpoint
returns `{ "records": [...], "total": N, "next_cursor": "...", "agents": [...], "totals": {...} }`: `records` is one page of at most 50 sessions (not every row), `total` is the count of every matching session, `next_cursor` is empty on the last page and otherwise goes back as `cursor` for the next 50, and `totals` and `agents` (one sum per agent: `name`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cost_usd`, `num_turns`) cover every matching session, not only the page; a bad `limit` or `cursor` is a 400; grouping endpoints return
their named collection (`by_agent_type`, `turns`, `buckets`, `teams`, or
`branches`) and, where applicable, a `totals` object.

`by_model` has one row per agent type and model id: `agent_type`, `model`,
`num_sessions`, `input_tokens`, `output_tokens`, `cache_read_tokens`,
`cache_write_tokens`, `total_tokens` and `cost_usd`. The model is the one each
usage row recorded (a Claude assistant message, a Codex turn context), so a
session that switched models is split between the models' rows. Usage with no
recorded model, including everything stored before models were recorded, is the
row with `model` `""`; it is never filled with a guess. The list is `[]` when
there is no usage.

`by_thinking` has one row per agent type, model and thinking level (`agent_type`,
`model`, `thinking`, `input_tokens`, `output_tokens`, `cache_read_tokens`,
`cache_write_tokens`, `total_tokens`, `thinking_tokens`, `cost_usd`,
`num_calls`). The level is the one each call's turn ran at as the CLI's
transcript recorded it (Claude's `effort` on an assistant entry, Codex's
`turn_context` effort), kept by UTC hour as calls are recorded, so a `since`
inside an hour includes that hour. `thinking_tokens` is what the CLI reported
for thinking (Claude's `thinking_tokens`, the difference of Codex's cumulative
`reasoning_output_tokens`); it is shown apart and never added to a total.
`model` is the call's model, as in `by_model`; `""` is a call that named none and
every row kept from before the model was in the key (the table was rebuilt with
those rows under `""`, none lost or guessed). Each agent type and model also has a
row with `thinking` `""` ("Not reported") for the rest of that model's usage:
calls whose turn recorded no level, a CLI that writes no thinking level in its transcript (`agy`, `pi`), and
everything from before levels were tracked. (Antigravity `agy` 1.4.7 writes `input_tokens`, `cache_read_tokens`, and `output_tokens` on the `PLANNER_RESPONSE` rows of its transcript, `~/.gemini/antigravity-cli/brain/<agy-conversation-id>/.system_generated/logs/transcript.jsonl`; `TokenPoller` records them per model call (`internal/background/token_poller_agy.go`), finding the transcript by the conversation agy's own hook named for the session (`transcriptlink.BindAgy`, `jsonl.ResolveAgyTranscript`).) It is the model's total in `by_model`
less the tracked levels, and never the level an agent was launched with. The
tracked rows with model `""` come out of the type's remainders (the model-less
remainder first, then the models' largest first), so a type's rows add up to its
totals and nothing is counted twice or attributed to a model. By provider is
`by_agent_type`: one source for the provider totals.

A live session's `model` (the sidebar feed and `GET /api/sessions/live`) is the
model the agent uses now: the transcript's latest (Claude, Codex), else the one
agy's hooks last reported (`modelName` on `SessionStart` and turn-opening `PreInvocation` in `cmd/coral-hook-agentic-state/main.go`), else the one it was launched with.
`model_source` says which: `transcript`, `hook` or `launch`. The field is absent
when none is known.

To submit a session snapshot, see
`POST /api/sessions/live/{name}/token-usage` in [Sessions](sessions.md).
