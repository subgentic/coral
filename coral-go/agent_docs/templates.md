# Templates API

Coral proxies the [davila7/claude-code-templates](https://github.com/davila7/claude-code-templates) GitHub repository to provide agent and command templates. Responses are cached in memory for 1 hour.

Templates are Markdown files with YAML frontmatter containing metadata (name, description, tools, model, etc.) and a body with the template content.

## Agent Templates

### List Agent Categories

```
GET /api/templates/agents
```

Lists top-level agent template directories from GitHub.

**Response:**
```json
{
  "categories": [
    { "name": "coding", "type": "dir" },
    { "name": "devops", "type": "dir" }
  ]
}
```

### List Agents in Category

```
GET /api/templates/agents/{category}
```

Lists agent template files (`.md`) in a specific category.

**Parameters:**
| Name | In | Description |
|------|-----|-------------|
| `category` | path | Category directory name |

**Response:**
```json
{
  "agents": [
    { "name": "code-reviewer", "filename": "code-reviewer.md" }
  ],
  "category": "coding"
}
```

### Get Agent Template

```
GET /api/templates/agents/{category}/{name}
```

Returns a specific agent template with parsed YAML frontmatter and markdown body.

**Parameters:**
| Name | In | Description |
|------|-----|-------------|
| `category` | path | Category directory name |
| `name` | path | Template name (with or without `.md` extension) |

**Response:**
```json
{
  "name": "Code Reviewer",
  "description": "Reviews code for bugs and style issues",
  "tools": "bash,grep,read",
  "model": "haiku",
  "body": "You are a code reviewer...",
  "category": "coding"
}
```

## Command Templates

### List Command Categories

```
GET /api/templates/commands
```

Lists top-level command template directories.

**Response:**
```json
{
  "categories": [
    { "name": "git", "type": "dir" },
    { "name": "testing", "type": "dir" }
  ]
}
```

### List Commands in Category

```
GET /api/templates/commands/{category}
```

Lists command template files in a category.

**Parameters:**
| Name | In | Description |
|------|-----|-------------|
| `category` | path | Category directory name |

**Response:**
```json
{
  "commands": [
    { "name": "commit-message", "filename": "commit-message.md" }
  ],
  "category": "git"
}
```

### Get Command Template

```
GET /api/templates/commands/{category}/{name}
```

Returns a specific command template with parsed frontmatter and body.

**Parameters:**
| Name | In | Description |
|------|-----|-------------|
| `category` | path | Category directory name |
| `name` | path | Template name (with or without `.md` extension) |

**Response:**
```json
{
  "name": "Commit Message",
  "description": "Generates a commit message from staged changes",
  "allowed_tools": "bash,grep",
  "argument_hint": "arg1 arg2",
  "body": "Generate a commit message...",
  "category": "git"
}
```

## Error Handling

Category and list endpoints (`GET /api/templates/agents`, `.../agents/{category}`, `.../commands`, `.../commands/{category}`) return HTTP 200 even on GitHub API failures, with an `error` field in the response so the UI can still render an empty list. Single-template endpoints (`.../agents/{category}/{name}` and `.../commands/{category}/{name}`) return `400` (invalid path), `404` (not found), or `502` (upstream GitHub error):

```json
{
  "error": "GitHub API returned 403",
  "categories": []
}
```

This graceful degradation means the UI can always render (with an empty list) rather than showing a hard error.

## Team templates (built-in and saved)

The endpoints above proxy single-agent and command Markdown templates from GitHub. Coral's **team templates** are separate:

- **Built-in team templates** (`coding-team`, `consumer-research`, `dungeon-master`, `overnight-run`, `builder-and-reviewer`, `bug-sweep`, `docs-and-tests-catch-up`, `research-and-write-up`) live in Coral (`internal/teamtemplates/builtin.json`). Each member carries explicit `capabilities` (or falls back to Coral's shipped capability set; Coding Team's four developer roles include `git_write`). See [Built-in team templates](teams.md#built-in-team-templates-and-solo-templates).
- **Saved team templates** are stored in user settings (`saved_team_templates`). Choosing **Save as template** on a team keeps both its member definitions (including capabilities) and its approved workers (`workers`).
- **Playbooks** pick any built-in or saved team template with `team.template` (a saved template wins on name collision), may set per-member `team.models`, may narrow `team.capabilities`, and seed template or `team.workers` roles onto the board before agents start. See [Playbooks](playbooks.md).

## Fetch limits and invalid names

A category or template name is one path segment: 1–100 ASCII letters, digits, dots, underscores or hyphens. `.` and `..` are refused. Invalid segments return `400 bad_template_name`. Successful fetches are cached for one hour; failed fetches for one minute. The cache holds at most 256 entries and 16 MiB, and a response is bounded at 2 MiB. A fetched template is external content, not permission to run its commands.
