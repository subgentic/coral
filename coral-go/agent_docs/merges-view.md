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
coral-board merges create <name> --repo DIR [--branch B] [--teams a,b] [--movers who,who] [--description TEXT] [--column key=word] [--stage key=word]
coral-board merges edit <id> [same options]
```

Only the Operator, or an Orchestrator, can list, show, create or edit (a queue's view carries other teams' task titles), and an Orchestrator does so only when the Operator asked for a queue: do not create one on your own. The folder must be in a repository a team's agents work in; Coral stores that repository's root. An Orchestrator's queue takes its own team's tasks only (none named means its own); only the Operator adds other teams. Each create or edit is posted to the teams the queue covers, with who did it. `edit` changes what you name and leaves the rest; `--stage waiting=` (an empty word) puts that word back to its default, and `--teams ""` means every team again.

API: `GET /api/merges?queue=<id>` (the view), `GET /api/merges/queues`, `GET|PATCH /api/merges/queues/{id}`, `POST /api/merges/queues`. None of them goes through Coral Hub.
