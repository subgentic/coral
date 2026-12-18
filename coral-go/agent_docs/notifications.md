# Notifications API

Push notifications to the Coral UI from workflows, hooks and agents (`coral-agent notify`) or from the dashboard. Notifications appear in real-time via WebSocket.

`coral-agent notify --title "…" [--message "…"] [--level info|success|warning|error] [--alert]` sends one from an agent (with its session token), from a workflow step or from your own terminal (signed as the Operator). On this computer with strict local auth (the default), the API key is not accepted on this route: a request with no agent token and no Operator signature is refused (401 `session_token_required`).

## Create Notification

```
POST /api/notifications
```

**Request Body:**
```json
{
  "title": "Build Complete",
  "message": "All 42 tests passed",
  "type": "toast",
  "level": "success",
  "link": {
    "label": "View docs",
    "url": "docs://workflow-quickstart"
  }
}
```

| Field | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| `title` | string | One of title/message required | — | Bold heading text, at most 200 bytes |
| `message` | string | One of title/message required | — | Body text, at most 4096 bytes |
| `type` | string | No | `"toast"` | `"toast"` (bottom-right notifications column, auto-dismiss) or `"alert"` (centered modal, requires OK click) |
| `level` | string | No | `"info"` | `"info"`, `"success"`, `"warning"`, `"error"` — controls icon and styling |
| `link` | object | No | — | Optional link shown in the notification |
| `link.label` | string | Yes (if link) | — | Link text |
| `link.url` | string | Yes (if link) | — | Where the link goes: `docs://name` opens a doc in the Docs tab, an `http(s)://` address opens in a new tab, and a dashboard path (for example `/team/my-team/messages`) opens that page. Anything else (`javascript:`, `data:`, `file:`, `//host`, `/api/...`) is refused with 400. At most 2048 bytes; `link.label` at most 200 characters. |

**Response:**
```json
{
  "id": 1,
  "title": "Build Complete",
  "message": "All 42 tests passed",
  "type": "toast",
  "level": "success",
  "link": { "label": "View docs", "url": "docs://workflow-quickstart" },
  "created_at": "2026-04-02T12:00:00Z"
}
```

## Notification Types

### Toast (`type: "toast"`)

Appears in the bottom-right notifications column and auto-dismisses after 8 seconds. User can click ✕ to dismiss early. Best for status updates and non-critical messages.

An agent, through its own tool (it carries the agent's session token):

```bash
coral-agent notify --title "Deploy Complete" --message "v1.2.0 is live" --level success
```

The request `coral-agent notify` sends, for its shape (a bare `curl`, with or without the API key, is refused 401 `session_token_required`: only an agent's token or the Operator is accepted here). The alert below is the same request with `type` and `link`:

```bash
curl -X POST http://localhost:${CORAL_PORT}/api/notifications \
  -H 'Content-Type: application/json' \
  -d '{"title": "Deploy Complete", "message": "v1.2.0 is live", "level": "success"}'
```

### Alert (`type: "alert"`)

Centered modal overlay that requires the user to click OK. Supports an optional link button. Best for important messages that require acknowledgment.

```bash
curl -X POST http://localhost:${CORAL_PORT}/api/notifications \
  -H 'Content-Type: application/json' \
  -d '{
    "title": "Welcome to Coral Workflows",
    "message": "Automate multi-step tasks with shell commands and AI agents.",
    "type": "alert",
    "level": "info",
    "link": {
      "label": "Read the Workflow Quickstart →",
      "url": "docs://workflow-quickstart"
    }
  }'
```

## Levels

| Level | Icon | Use for |
|-------|------|---------|
| `info` | 💬 | General information |
| `success` | ✅ | Completed tasks, passing tests |
| `warning` | ⚠️ | Non-critical issues, deprecations |
| `error` | ❌ | Failures, critical issues |

## Delivery

Notifications are delivered via the existing `/ws/coral` WebSocket connection. They are:
- **Ephemeral** — stored in memory only, not persisted to database
- **Per-connection delivery with ack** — each `/ws/coral` connection tracks its own cursor and receives unseen notifications until it acknowledges them (or they expire), so multiple tabs do not steal notifications from each other
- **Expired after 5 minutes** — undelivered notifications are automatically pruned

## Usage in Workflows

Notifications are especially useful in workflow shell steps for reporting results:

```json
{
  "name": "notify-result",
  "type": "shell",
  "command": "coral-agent notify --title 'Tests Complete' --message 'All passed' --level success"
}
```

Use `StepFailed` hooks to send error notifications:

```json
{
  "hooks": {
    "StepFailed": [{
      "hooks": [{
        "type": "command",
        "command": "coral-agent notify --title 'Step Failed' --message 'Check workflow run logs' --level error"
      }]
    }]
  }
}
```

## From a hook, a workflow step or an agent: `coral-agent notify`

```bash
coral-agent notify --title "Deploy Complete" --message "v1.2.0 is live" --level success
coral-agent notify --title "Review needed" --message "PR #42 is ready" --alert
```

It sends the same request as the `curl` examples, with the caller's identity (an agent's session token, or the command-line signature in your own terminal or a workflow step), so it keeps working with [strict local auth](auth.md#strict-local-auth-the-default), where a plain `curl` is refused (401 `dashboard_auth_required`).

## Environment

The `CORAL_PORT` environment variable is available in all workflow steps and agent sessions, making it easy to construct the notification URL.

## Limits (#4602)

A notification's `title` is at most **200 bytes** and its `message` **4096 bytes**; over either is a `400` that names the limits. The server keeps the newest **200** notifications (older ones are dropped, delivered or not).
