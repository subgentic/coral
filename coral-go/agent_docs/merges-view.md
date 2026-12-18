# Merges view and its queues

The **Merges** view in the dashboard shows approved changes and where each stands: waiting, landed on the main branch, or released (and in which release). It reads a **merge queue**. Coral has no merge queue until the Operator asks for one.

## What a queue is

A queue belongs to Coral, not to a team. It watches one repository and branch and takes the approved changes of every team whose agents work in that repository, or of a list of teams the Operator chose. There can be several (for instance one per repository). Each queue has:

- a name, the folder of the repository it watches and its branch (default: the repository's main branch);
- the teams that feed it (none named means every team working in that repository);
- the words its view shows for the columns (`task`, `change`, `stage`) and the stages (`waiting`, `landed`, `released`, `unknown`), and a one-line description;
- who may move an item between stages (`operator`, `orchestrator` or an agent's name; default: the Operator and Orchestrators).

Whether a change has landed is read from git (it is an ancestor of the branch), and a release is the first `vX.Y.Z` tag that holds it. When git cannot answer, the row says unknown and why: it never says "not landed" on a guess.

## Commands

```
coral-board merges queues [--json]       # list the queues; says so when there is none
coral-board merges show <id> [--json]    # one queue in full
coral-board merges create <name> [--repo DIR] [--branch B] [--teams a,b] [--movers who,who] [--description TEXT] [--column key=word] [--stage key=word] [--stage-list FILE] [--release-branch PATTERN] [--match-trailer]
coral-board merges edit <id> [same options]
```

Only the Operator, or an Orchestrator, can list, show, create or edit (a queue's view carries other teams' task titles), and an Orchestrator does so only when the Operator asked for a queue: do not create one on your own. The folder must be in a repository a team's agents work in; Coral stores that repository's root. An Orchestrator's queue takes its own team's tasks only (none named means its own); only the Operator adds other teams. Each create or edit is posted to the teams the queue covers, with who did it. `edit` changes what you name and leaves the rest; `--stage waiting=` (an empty word) puts that word back to its default, and `--teams ""` means every team again.

## A stage list of your own

A queue with no list shows three stages: Waiting, Landed (on the queue's branch) and Released (in a `v*` tag). To show your own, give `merges create` or `merges edit` a file with `--stage-list FILE` (YAML or JSON; `--stage-list default` goes back to the three):

```yaml
stages:
  - key: approved          # always first: a review round approved these exact bytes
    word: Ready
  - key: merged
    word: Merged
    reached: { on_branch: main }     # the change is on that branch (or its patch is, after a rebase)
  - key: tagged
    word: Tagged
    reached: { in_tag: "v*" }        # a tag matching the pattern holds it; its name is the stage's value
    group: true                      # rows group under that tag (in_tag: v* only for now)
```

Up to 8 stages. A row stands in the last stage whose check says yes; when git cannot answer, the row is Unknown (and says why), never a stage. `GET /api/merges` gives each row `stage` (and `stage_value`, the tag), the queue its `stages`, and `stage_counts` counts the rows per stage; `landed` and `release` stay as they were. A queue stored with a list reads on an older Coral as a plain Waiting, Landed, Released queue.

## Changes that land on a release branch first

A stage can read `reached: { on_branch: { of: release } }`: the branch named for the change's release. Stages Approved, On release branch, On main, Tagged then show a change where it really is; a fix that went straight to main reads On main with the release branch passed over (not a failure).

- **Name the branch, once for the release:** `coral-board merges batch start <queue> --release v0.9.4 --branch release/v0.9.4` or `merges batch edit <queue> <batch> --release v0.9.4 --branch release/v0.9.4`. Every batch of that release reads it; `--branch ""` clears it. Coral never works a branch out from a version or from the branches it finds. A queue may state its own rule, `merges edit <queue> --release-branch "release/{version}"`: naming a release then fills in the branch (the answer says "from this queue's pattern"); a branch you name yourself is never overwritten by the rule.
- **A change with no release named** (not in a batch with one) shows "no release is named for it" as what it waits on; it is not Unknown. So does a release with no branch yet, or whose branch does not exist yet.
- **How a change is found on a branch**, in this order, and the row says which answered (`stage_match`: `ancestor`, `same_patch`, `task_commit`, `trailer`): its approved commit is an ancestor; a commit of the branch has the same patch (a rebase or cherry-pick: "on main as e96703aa93 · same patch"); the task names the commit (`coral-board task mark-landed <id> --commit SHA`, for a squash or a hand-resolved conflict); a commit carries the trailer `Coral-Task: <team>#<id>`. The last is off unless the queue sets `--match-trailer`, because anyone who can commit can write one. The first two are git's answer; the last two are someone's word, and the row says so.
- Each release group in `GET /api/merges` (`releases`) carries `stage_counts`, and the view's group heading reads "v0.9.4 · planned · branch release/v0.9.4 (named by DevOps)" with the counts per stage.

## A stage the service reports itself (url)

When a service answers on an address with the commit or the version it runs, a stage can read it:

```yaml
  - key: production
    word: Production
    reached: { url: "https://shop.example/version", holds: commit }   # or holds: version
```

- **Approval first.** Coral calls the address only after the Operator approved exactly that text. When the Operator writes it, it is approved; when an Orchestrator does, Coral asks the Operator in Needs you (Approve or Deny) on the Orchestrator's team. Changing the text asks again; a denied address is never called. Until then the stage says why, and a change that might be there reads Unknown.
- **The read.** https only, no user name or password, no query and no fragment (nothing secret belongs in the address); at most every 5 minutes (one read serves every row), 10 seconds at most, a redirect is not followed, and only the first 64 KiB is read. Coral connects only to public addresses: a name that resolves to loopback, link-local (such as 169.254.169.254), private, unspecified or multicast addresses is refused at connect time, and no proxy from the environment is used.
- **The answer.** Plain text whose first word is the commit (7 to 40 hex characters) or the version (`v1.4.2`, `1.4.2-rc.1`); or JSON with a `commit`, `sha` or `revision` field (`version`, `tag` or `release` for a version), at any depth. Nothing else of the answer is kept or shown.
- **Reached.** A change at or before the commit the service runs is in the stage (`holds: version` finds the tag of that version, with or without the `v`). A commit or a version this repository does not have makes the stage Unknown, with why. Only a change that reached the stage before it asks.

`GET /api/merges` gives the queue `url_checks`: per url stage the address, `state` (approved, pending or denied), `value` (what the service runs), `error` and `read_at`.

## The batch record (for the agent that lands changes)

Git and the review rounds cannot say what order changes go in, which batch a change was tested in, or why one was sent back. The landing agent (DevOps) records that, so the Merges view can show it. A queue holds **batches**: number 1, 2, 3, each with a state (`building`, `testing`, `passed`, `failed`, `landed`), the **tested head** and the CI **run**.

```
coral-board merges batch start <queue> [--run REF] [--release vX.Y.Z]   # opens the next batch; --release names the release it is planned for
coral-board merges batch edit <queue> <batch> --release vX.Y.Z   # plan (or change) the release of a batch; --release "" clears it
coral-board merges batch add <queue> <batch> <task...> [--base SHA]   # tasks in the order they should land; --base is the commit they were submitted on
coral-board merges batch tested <queue> <batch> --head SHA [--run REF] [--result pass|fail|testing] [--note TEXT]
coral-board merges batch landed <queue> <batch>               # only a passed batch lands
coral-board merges send-back <queue> <task> --reason TEXT     # a task leaves the queue, with why
coral-board merges order <queue> <task...>                    # these tasks first, in this order
```

**Planned release.** `--release v2.1.31` on a batch says which release its changes are for. The Merges view then groups the batch's waiting changes, and its changes that are on the branch but in no tag yet, under `v2.1.31 · planned`, above "Not in a release". Git still decides where a change really is: once a `vX.Y.Z` tag holds it, the change moves to that tag's group (the planned one or another), and a change git cannot place stays Unknown. A plan is not a result, so it can be set or changed on a landed batch too.

A flow: `batch start`, `batch add` the approved tasks, `batch tested --result testing --head <sha> --run <link>` when the run starts, `--result pass` or `fail` when it ends, `batch landed` after the merge. A task that goes red is sent back with `send-back`; adding it to a later batch clears that. Landing itself is never typed: the row's `landed` still comes from git.

Who may write: the Operator, an Orchestrator of a team the queue covers, or an agent the queue lists as a mover (`--movers`) that is on a covered team. Tasks must be on a covered team's board (the Operator may name any). Only an outcome is posted to the teams the queue covers: one line when a batch is recorded as landed and one per send-back (a start or a test result is not).

In `GET /api/merges` each row also has: `place` (1-based place in the queue: ordered tasks first, then oldest approval first; null when sent back), `batch` (`number`, `state`, `tested_head`, `run`, `release`, `result`, `note`; null when in none), `release` (`state` is `released`, `planned`, `next`, `none` or `unknown`, and `version`; `planned` is a row of a batch with a `release` that no tag holds yet), `base`, `sent_back` (`reason`, `by`, `at`; null otherwise) and `requested_by` (`name` of the task's creator and whether that is the Operator). A batch recorded as landed shows `state: "recorded"` until git confirms every task of it is on the branch; then it reads `landed`. A task that was sent back is listed even though its review round is no longer approved (at most 50 such rows). The queue carries `batches` (the last 50) with their `task_ids`.

API: `GET /api/merges?queue=<id>` (the view), `GET /api/merges/queues`, `GET|PATCH /api/merges/queues/{id}`, `POST /api/merges/queues`; the record: `POST /api/merges/queues/{id}/batches`, `POST /api/merges/queues/{id}/batches/{n}/tasks`, `PATCH /api/merges/queues/{id}/batches/{n}`, `POST /api/merges/queues/{id}/send-back`, `POST /api/merges/queues/{id}/order`. Through Coral Hub, the read (`GET`) routes are served at View tier to the computer's linked owner only (with repository paths stripped and text redacted); all write routes are local to this computer only.

**Release batches kept current by Coral.** For a queue with a `release_branch` rule (`release/{version}`), Coral keeps its release batches up to date from git once a minute, so no agent has to. Every step is a notice on the covered teams' boards ("recorded merge batch N as landed …"), recorded under the name Coral.

1. **Open.** When a branch matching the rule appears for a release newer than the newest tag, and the release has no batch yet, Coral opens one: `release` and `branch` set, `created_by` Coral.
2. **Fill.** An approved task of the queue's teams that Coral finds on that release's branch (the same answers the view uses: its approved commit is an ancestor, a commit has the same patch (a cherry-pick or rebase), the commit the landing agent recorded, or the trailer when the queue allows it) is added to that release's batch while it is `building`. A release's earliest branch takes a task that is on several. A task that is already in a batch, was sent back, is already in a release tag is never added. A task approved before the newest tag is added only if no release held it (see below).
3. **Close.** When the tag `vX.Y.Z` of a batch's release holds every task of the batch (matched the same way, against the tag), Coral records the batch as passed at the tag commit and landed, with a note saying Coral closed it. If the tag lacks a task the batch stays open and its row says which ("Coral: tag v2.1.33 lacks task #12"), until a person writes a note of their own. Nothing is decided while git cannot answer.

4. **Not found in a release.** When a newer tag exists and a task approved before it is in none of that tag's matches (ancestor, same patch, the commit the landing agent recorded, trailer), Coral marks it "not found in a release" (`release_state: "not_found"`, `not_found_in` = the tag, on the Merges row `release_note`), tells the board once, and keeps the row in the Merges view instead of hiding it with older history. It also joins the next open batch like any approved task. It stops being marked when it ships (a later tag holds it, or `mark-landed`) or is sent back. `coral-board task show` and `task list` say "not found in a release" (or "planned vX, not found in a release"); the per-board task list also carries `target_release` and `shipped_in`. Only tasks approved since the previous tag, and ones already marked, are searched, once per tag. Nothing is marked while git cannot answer.

**One group per release (#25225).** Once a release's tag exists the view never shows it as `planned`. A task the tag holds (ancestor, same patch, the recorded commit, trailer, or `mark-landed`) or that sits in a landed batch of that release shows Released in the tag's group. A task of its batch that no tag holds says "not found in a release" on its row. Only a release with no tag yet is planned.

Your commands still work and win. Coral never edits or replaces a batch that has landed or failed, never re-adds a task sent back, and never opens a second batch for a release that has one.

**A task's release label** (#25154). `target_release` is the release a task is planned for: a plain tag (`v2.1.33`) set by hand or by Coral, or the word `next`, which Coral replaces with the release of the batch that is open when the task is approved. `shipped_in` is the first release tag that holds the change, read from git and never typed (`GET .../tasks/<id>` and the task lists carry both). A task planned for one release that ships in a later one shows both ("planned v2.1.33, shipped v2.1.34").
- Set by hand (the Operator or an orchestrator, never the task's author): `coral-board task add "title" --target-release v2.1.33`, `coral-board task target-release <id> v2.1.33|next|none` (`PATCH .../tasks/<id>` with `{"target_release": ...}`, on its own). Set by Coral: when it adds a task to a release's batch and nobody planned one.
- A hand-planned task that is approved joins that release's open batch: the plan is the pick. A task sent back, or already shipped, is never pulled in.
- Seen with `coral-board task list --release v2.1.33` (planned for it or shipped in it), `coral-board search "text" --release v2.1.33`, `task show` and `task detail`, and the list rows.
- `shipped_in` is found by the same once-a-minute pass: the release tag that contains the approved commit, or (for a pick) the tag of the release whose batch holds the task and that the matcher finds it on. The first tag stays. Not in this slice: the task page and the Needs you rows (no new screen element yet).

**Waiting on.** Every row says what it waits on to reach the next stage: `waiting_on` has `kind` (gate, ok, ok_given, hold, author, unknown, next or done), `text` and `detail`. A held item has `hold` (`reason`, `by`, `at`). `stage_oks` lists the OK questions the Operator has not answered, each with its batch, change count, who asked and the ids of its two buttons. A stage's `needs` is part of `queue.stages`. See resource-queue.md for asking, holding and releasing.


### Shipped releases and replacement commits

A queue with a `release_branch` rule and no custom stage list includes **On release branch** between Waiting and Landed. It checks the approved commit or its patch against the branch named for the batch's release. The stage cards count those changes separately.

A tagged release whose rows are all Released or Unknown moves into **Shipped**, closed initially, newest release first. Open Shipped, then a release, to read its rows. Only the first current release opens initially; manually opened groups stay open across refreshes.

If the recorded approved commit is unavailable, Merges also looks for a trailing task number in a commit subject (`Fix toolbar (#123)`, not a mere mention of `#123`), or a scoped `Coral-Task: team#123` trailer. This is a claim made by the commit author, shown as **task number names this commit**; it is not a patch comparison. Unknown rows show the reason the repository could not place them.
