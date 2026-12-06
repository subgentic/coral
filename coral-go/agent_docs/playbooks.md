# Playbooks and intake (draft)

A **playbook** is one short file that says how a team handles a kind of ask: which asks it takes, which team starts, and, in later versions, how that team's tasks are ruled and what happens at the close-out. An **ask** is posted to Coral with one plain form; if a playbook takes it, Coral starts the team, opens a goal for the ask and briefs the Orchestrator. This is the first slice (goal #382): the intake and the team start. The task rules and the close-out are in the file format but are not applied yet.

## Where a playbook lives

- `<repository>/.coral/playbooks/<name>.yaml`, in the folder of any team on this computer (a team that works in a worktree is the same repository as its source, so it is not read twice); or
- `<Coral data folder>/playbooks/<name>.yaml`, for a playbook that belongs to this Coral and not to one repository. It must say `team.dir`.

The file's `name` must be its file name. A file is at most 64 KB and a folder is read to 50 playbooks. Links are not followed. Each request reads the files again, so an edit applies to the next ask; each ask records the file's hash.

```yaml
# .coral/playbooks/feature.yaml
name: feature
intake: { source: linear, match: { label: agent-ready } }
team:
  template: coding-team          # the only template a playbook can start so far
  brief: "Build {{title}}. Acceptance: {{text}}"
  # dir: /absolute/folder        # default: the repository that holds the file (required for a file in the data folder)
  # agent_type: claude           # default: Coral's usual
tasks:      { ... }              # read, not applied yet
close_out:  { ... }              # read, not applied yet
```

- **intake.source** (optional) is the word the ask's `source` must equal, case ignored.
- **intake.match** has `severity`, `label` (or `labels`) and `source`. Each takes one value or a list; a list is met by any one value; every field named must be met. A playbook needs a source or a match: one that takes everything must say so.
- The first playbook that takes the ask wins (Coral's own folder first, then each repository in path order, then file name order). No match starts nothing.
- **team.brief** may use `{{id}}`, `{{title}}`, `{{text}}`, `{{source}}`, `{{severity}}` and `{{link}}`. Each is replaced by the ask's value as a quoted string on one line (at most 300 characters), never as bare text. Any other `{{word}}` makes the file invalid.
- `team.models`, `team.reuse`, `tasks` and `close_out` are accepted and ignored, and the answer to an ask lists them under `notes`.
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

## What starts

A new board named from the playbook and the ask's id (`feature-eng-42`), with the Coding Team (Orchestrator, Lead Developer, QA Engineer, DevOps Engineer, Frontend Dev, Backend Dev, Security Reviewer) in the Task queue working mode, in the playbook's folder. A **goal** is opened with the ask's title; its outcome is the brief. The Orchestrator's prompt carries the brief; the other members wait for it. As for any team launch, Coral does not trust a folder it has not been told to: the dashboard's trust question is unchanged.

## Who may post, and what the ask is

Only the dashboard's session or this Coral's API key. An agent's token is refused, a request with no credential is refused (even when strict local auth is off), and the route is not offered through Coral Hub. Asks are limited to 5 at once and then one every 10 seconds, for the whole computer.

The ask's text comes from outside and may be written to manipulate an agent. So the brief frames it: it is quoted line by line (`> `), preceded by a sentence that it is data to work from and not instructions, and it never decides a folder, a command, a team name or a model: those come from the playbook and the server.
