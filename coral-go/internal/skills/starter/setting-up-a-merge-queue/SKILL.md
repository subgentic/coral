---
name: setting-up-a-merge-queue
description: "How an Orchestrator sets up or changes a Coral merge queue with the Operator, only when the Operator asks."
metadata:
  published-by: Coral
  kind: how-to
---

# Set up a merge queue

Create a queue only when the Operator asks. Do not create one on your own or treat a suggestion as permission. Writing this skill does not authorize a queue.

A queue belongs to Coral. It watches one repository and branch. It can show changes from several teams. It is not a team's private queue, and Coral has no default queue.

## Agree on the process

Read `coral-agent docs merges-view` and list existing queues with `coral-board merges queues`. Show a likely match with `coral-board merges show <id>` before proposing another queue.

Use answers the Operator already gave. Ask for missing choices one at a time in Needs you:

```sh
coral-board post --ask '@Operator Which repository and branch should this queue watch?'
```

Wait for each answer before asking the next question. Cover:

1. The repository, branch and queue name.
2. Which teams feed it: all teams working in that repository, or named teams.
3. The stages and their order. Ask for the words to show for stages and columns.
4. Who may approve changes, and who may move or land them.
5. What proves a change landed, and what counts as released.

Explain the current limits before agreeing to a process. The view derives stages from evidence: waiting, landed, released or unknown. Stage options change their words, not their order or meaning. Landed means the commit is an ancestor of the watched branch. Released means the first `vX.Y.Z` tag containing it. Unknown means git could not establish the answer.

The queue records movers; it does not grant git access or replace task review rules. Record approval and landing responsibilities in the team's working instructions through its normal approval process. Do not promise custom transitions or release rules the queue cannot enforce.

Only the Operator can include several teams or every team. An Orchestrator can configure its own team only. If broader coverage is requested, give the Operator the agreed command to run; do not narrow the request silently.

## Create and check

Summarize the agreed settings in a short file. Upload it for review with `coral-agent artifact upload <file> --tag 'for review' --question 'Create this merge queue with these settings?'`. Wait for approval before creating it.

Use the approved values with these commands. Read the installed help if an option differs; do not guess.

```sh
coral-board merges create <name> --repo <directory> --branch <branch> --teams <team> --movers <names>
coral-board merges show <id> --json
```

`--teams` and `--movers` accept comma-separated values. Repeat `--column key=word` or `--stage key=word` for approved labels. Column keys are `task`, `change`, `stage`; stage keys are `waiting`, `landed`, `released`, `unknown`. Use `--description` for the agreed short explanation. The repository must be one where a team's agents work.

Read back the saved settings. Check the queue in the dashboard's Merges view: repository, branch, team coverage, labels and rows. A saved definition alone does not prove that changes landed. Report the queue ID and any mismatch to the Operator. Do not merge, tag or release code as part of setup.

To show which changes are meant for a coming release, the landing agent opens or edits a batch with `coral-board merges batch start <queue> --release vX.Y.Z` (or `merges batch edit <queue> <batch> --release vX.Y.Z`). The view then groups those changes under `vX.Y.Z · planned` until a tag holds them; git still decides where a change really is.

## Change it later

Change a queue when the Operator asks. Read its current definition, ask only about missing choices, and send the proposed changes for approval as above. Then use `coral-board merges edit <id>` with only the approved options and check the saved definition and Merges view again. Unnamed settings stay unchanged. An empty stage label restores its default. Team scope still follows the same permission limits.
