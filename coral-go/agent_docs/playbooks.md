# Playbooks and intake (draft)

A **playbook** is one short file that says how a team handles a kind of ask: which asks it takes, which team starts, and, in later versions, how that team's tasks are ruled and what happens at the close-out. An **ask** is posted to Coral with one plain form; if a playbook takes it, Coral starts the team, opens a goal for the ask and briefs the Orchestrator. This is the first slice (goal #382): the intake and the team start. The task rules `reviewers` and `evidence` apply in `warn` (second slice); the close-out of an ask (summary, callback, sleep) applies when its goal closes (third slice); `close_out` in the file is still read and not used.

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
tasks:
  move:
    review:   { reviewers: 2 }          # applied, at warn
    evidence: [pull_request, commit]   # applied, at warn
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

## Task rules (warn)

`tasks.move.review.reviewers: N` and `tasks.move.evidence: [pull_request, commit]` apply to the tasks of the goal a playbook started. When a task's last reviewer approves, and again when the task completes, Coral checks:

- **reviewers**: at least N distinct reviewers approved the newest approved round, and that approval covers the head (a patch attached after the approval means the approvals were of other bytes, so none count). The author never counts; one reviewer twice counts once.
- **pull_request**: a pull request link is recorded on the task (a pull-request row, a link or text in its rows, or a pull-request link in the completion message). **commit**: a commit is recorded (the candidate revision, or a patch or landed-commit row with a revision).

A rule that is not met never refuses the approval or the completion: it is recorded as a **rule warning** (task, rule, what is missing) shown on the task (`rule_warnings` in its detail) and on the goal (`rule_warnings` and `rule_warning_count`, the open ones). A warning closes (`met`) when a later check finds the rule met. `tasks.level` is `warn` (default) or `off`; `require` is read and applied as `warn` with a note. Review tasks and tasks outside such a goal are never checked. The rules are kept with the ask as the file said when it came: a later edit never changes a running ask. `areas`, `not_author`, `create`, `close` and other evidence kinds are read and noted, not applied.

A playbook in a repository may set `team.dir` only to a folder inside that repository (`playbook_dir_outside_repo` otherwise); only a file in Coral's own playbooks folder may name any folder. The reply (`playbook_file`) and a note on the new team's board say which file took the ask. Folder paths (`playbook_path`, the files in `playbook_problems`, the folder in a "folder is not there" reply) go only to the dashboard and API-key callers.

## Close-out: summary, callback, sleep

When the goal an ask started closes (done or dropped, by anyone: an agent, the dashboard, the CLI), Coral does three things, each once:

1. **Needs you:** one item, a question to the Operator about the goal ("Ask handled: ..."): the goal and how it closed, how many tasks completed, the pull request and commit links the tasks carry, and the open rule warnings. Close it once read.
2. **Callback:** if the ask named a `callback_url`, Coral POSTs the same summary as JSON (`"event": "ask.closed"`, `intake_id`, `ask_id`, `goal`, `tasks`, `rule_warnings`, `rule_warning_count`). It holds no folder, no secret and no callback address, and its texts are cleaned of terminal control and cut to a length. A try that does not get a 2xx is tried again after 1 min, 5 min, 30 min and 2 h; after the fifth failure it stops and says so on the team's board. The tries are kept, so a restart goes on where it was.
3. **Sleep:** the team is put to sleep by the same path as the Sleep button; nothing is deleted.

The steps are independent: a callback that keeps failing does not hold the team awake. A goal that is reopened and closed again is not closed out twice.

**Signature.** The 201 reply to an ask with a `callback_url` carries `callback_secret` once; no later read returns it, so keep it. Each callback has `X-Coral-Timestamp` (Unix seconds), `X-Coral-Delivery` (the intake id) and `X-Coral-Signature: sha256=<hex>`, the HMAC-SHA256 of `"<timestamp>.<body>"` with the secret. The receiver recomputes it, compares in constant time and refuses an old timestamp.

**Where Coral will call.** `https` only, no user name or password, no proxy. The address Coral connects to is checked after DNS, when it connects: a private, loopback, link-local (the cloud metadata address included), multicast, unspecified or reserved address is refused whatever the name said. A redirect is never followed (it counts as a failed try). 5 s to connect, 10 s in all, at most 4 KB of the answer read and none kept. `http` to an address on this computer is accepted only when Coral runs with `CORAL_INTAKE_CALLBACK_LOOPBACK=1` (tests, a connector on the same computer); the ask is refused at intake (`callback_url`) for an address Coral would never call.

**Not yet.** The pull request and commit links in the summary are what the tasks recorded, not checked against the code host or git. A later slice that refuses moves on missing evidence (slice 2) must verify them against git and the host before it relies on them.

## Who may post, and what the ask is

Only the dashboard's session or this Coral's API key. An agent's token is refused, a request with no credential is refused (even when strict local auth is off), and the route is not offered through Coral Hub. Asks are limited to 5 at once and then one every 10 seconds, for the whole computer.

The ask's text comes from outside and may be written to manipulate an agent. So the brief frames it: it is quoted line by line (`> `), preceded by a sentence that it is data to work from and not instructions, and it never decides a folder, a command, a team name or a model: those come from the playbook and the server.
