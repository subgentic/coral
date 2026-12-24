# Dashboard latency-budget guard (#3713 / #3740)

Opt-in, **epoch-only** harness that measures the dashboard's hot read endpoints under a
realistic seeded dataset, idle and under a CPU hog, and fails if any endpoint's p95 under the
hog exceeds its budget. It is **not** part of the normal test suite: it needs a large seeded
dataset, real tmux sessions and a CPU hog, so it is only meaningful on the epoch box.

## Run (on epoch)

```bash
# against the checked-out ~/coral (Linux/epoch only; opt-in)
QA_LATENCY_RUN=1 bash tests/latency/run_all.sh

# or against an isolated worktree at a specific commit (recommended, leaves ~/coral alone):
QA_LATENCY_RUN=1 GO=$HOME/go-install/go/bin/go REPO=/path/to/worktree bash tests/latency/run_all.sh
# On epoch the data lands under /sd2/$USER/qa-tmp and is removed on exit (see the team's internal notes); KEEP_TEST_DATA=1 keeps it.
```

It builds `coral` + the seeder (`seed/`, copied into the module as `cmd/qa3713seed` only for the
build, then removed), seeds an isolated `CORAL_DATA_DIR`, starts the server with `--cloud-url
off`, measures `idle` then `hog`, prints a combined table, checks the budgets, and tears
everything down (killing only the PIDs it started). Exit code is non-zero if any p95 is over
budget. It refuses to run unless `uname -s` is Linux and `QA_LATENCY_RUN=1` is set, so it never runs on
the operator's Mac or in the normal suite. Env overrides: `GO, REPO, WORK, PORT, N, NSESS, NBIG,
BIGMB, FILESN, HOG` (defaults seed 24 sessions, 4×80 MB transcripts, 5000 file dirs, N=100
samples, HOG = 2×`nproc`). Each hog process carries a 900 s `timeout`, and the trap removes the
server, the hogs, the tmux socket and the seeder copy.

## Budgets (p95 ms, under hog)

| endpoint | budget | note |
|---|---|---|
| team_availability | 50 | |
| board_status | 50 | |
| sleep_status | 10 | |
| chat | 15 | #3745 made trimChatPage cheaper; the #3851 baseline measured chat under-hog p95 = 8.2 ms (~2x headroom) |
| poll | 30 | |
| files | 45 | |

Set from the #3740 after-numbers run on main `296439a2` with headroom. Update the `BUD` map in
`run_all.sh` (and this table) when the budgets change.

## The 1,000-agent load test, simple form (goal #501, N12, task #29004)

`scale.sh` seeds a fixed-seed fleet into its own temp data folder and port (`--cloud-url off`; never `~/.coral` or `:8420`), starts a server cold, and measures it.
Run it on `mini` or a Linux box, never on the Operator's Mac:

```bash
PROFILE=small|medium|large SECONDS_STEADY=60 bash tests/latency/scale.sh
# on mini: coral-board resource claim mini --wait --run -- env SCALE_ALLOW_MAC=1 PROFILE=medium bash tests/latency/scale.sh
```

| Profile | Registered | Awake | Notes |
|---|---|---|---|
| small | 94 | 33 | the shape of 2026-12-23 |
| medium | 1,000 | 100 | the target; must pass |
| large | 5,000 | 100 | finds sudden drops; reported only |

Per agent: 30 board tasks, 370 messages, 100 events, 10 personal tasks (Large keeps Medium's totals). One big team (a fifth of the agents, at most 200), the rest in teams of 20.
Transcripts run 100 KB to 80 MB. `SEED=<n>` changes the data; the same seed gives the same agents, ids and sizes.
Without tmux the awake agents are seeded asleep, and the run reports `awake = 0` (a server resumes an awake agent that has no terminal by starting its CLI).

It prints the Medium pass marks (status and live-list p95, server CPU and peak RSS, timeouts and 5xx, the first status after a cold start) and writes `scale-metrics.json`
(`/tmp/scale-metrics-<profile>.json` when the run's folder is removed). A before and after run are compared by diffing two such files. It then runs the work-count checks with
`CORAL_SCALE_CHECKS=1`, so a check that main fails today prints its failure as the baseline.

Not in this simple form yet: the 100 `mock-agent` processes in real terminals (tmux and built-in), the 100 events/s, 2 posts/s and sleep/wake churn, the browser pages, the 1,000 events/s burst and the 2 s write pause.

### Work-count checks (run on every change)

`internal/server/routes/scale_work_count_test.go` counts work, not time, so it cannot flake: statements per status at 10 and 150 agents; transcripts opened by a status; transcripts
opened by an unchanged list rebuild; 100 state changes collapsing to one wake; 100 reads of an unchanged list costing one build. The check main fails today
(a status opens every sleeping agent's transcript) is held with `scaleKnownRed` until N2 lands, and runs under `CORAL_SCALE_CHECKS=1`.
