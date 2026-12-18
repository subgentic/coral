# How We Shortened the Gap Between Agentic Software Releases

A team of coding agents can produce changes faster than it can ship them. Reviews finish. Branches pile up. Then someone gathers the work, runs the combined tests, and discovers that changes which passed alone break each other.

We hit that problem releasing Coral, a desktop app built by a team of AI agents. We asked a Release Timing Auditor to watch the work as it happened. The job was to record starts, finishes and waits, then point out where the release stopped moving.

Across three releases, the gap between tags fell from about 33 hours to 11.6 hours to 5.5 hours. But the last release took longer to finish once its tests started. Both facts matter.

## Measure two clocks

One clock measures cadence: the time between release tags. Another measures the work inside a release. We used the first CI run to publication for that second clock, so the comparison does not hide time spent fixing failures after testing began.

| Release | Previous tag to this tag | First CI run to publication | Tasks merged |
|---|---:|---:|---:|
| v2.1.50 | About 33.0 hours* | 358 minutes | 155 |
| v2.1.51 | 11.6 hours | 219 minutes | 115 |
| v2.1.52 | 5.5 hours | 361 minutes | 27 |

*The baseline tag interval is inferred from the earlier tag's approximate time. The other intervals come from recorded tag and workflow times.*

Six of the 27 tasks merged for v2.1.52 were test-only fixes.

These are observations from different batches, not a controlled benchmark. The releases differed in size and content. The shorter gap does not prove that every stage became faster, or that the same changes will save the same time again.

## Start the next release while this one gates

Our baseline had a long stretch before combined testing. Nearly 27 hours passed between its first pick and its first CI run. A pick is an approved task selected for the release.

The team changed when it gathered those picks. While the current release ran its final checks, Release Prep opened the next release branch and began collecting approved work there. Developers could resolve conflicts against that branch before it became the next urgent release problem.

For v2.1.52, the next branch opened while v2.1.51 was still gating. That overlap helped shorten the gap between releases. We cannot separate its contribution precisely from the other changes, but it removed the need to begin gathering from an empty branch after every tag.

The roles stayed clear. The Orchestrator chose scope and routed blockers. Release Prep assembled the branch and ran trials. Developers fixed their changes. Reviewers checked the revisions. The Timing Auditor watched the waits. The release agent handled the final checks, tag and publication.

## Test the batch before the gather ends

We also stopped treating the freeze as the moment when combined testing could begin.

Release Prep pushed the approved work gathered so far to a trial branch. CI tested that snapshot while more reviewed changes arrived on the release branch. The next trial included the next batch and any ready fixes.

In v2.1.51, the first trial started about four minutes after the first pick (its picks were approved in advance). In v2.1.52, it started about 27 minutes after. That exposed failures during assembly, when authors could still work on them, rather than saving every interaction bug for the end.

Pushing every merge immediately would have cancelled running CI jobs under our branch concurrency rules. We used batches instead. A trial ran to its result while Release Prep continued merging. Test-only corrections rode the next trial rather than each starting another full run.

Browser tests also ran across 20 parts. The observed browser gate range changed from 30–38 minutes in the baseline to 18–32 minutes in v2.1.52. More parallel work reduced elapsed time, though it still consumed runner capacity.

## Use evidence tied to the candidate

A trial is useful only if the team knows which revision it tested.

For v2.1.51, a separate final gate took about 21 minutes. For v2.1.52, the last successful trial supplied the gate evidence for the release candidate. Release notes were added afterward, and the final dryrun still had to pass before tagging. We avoided repeating a full gate simply because the team had reached a new stage in its checklist.

Short checks helped too. A merged-head Go check could find broken module lists and other integration checks before another full trial. When waiting for a local test slot would delay the push, the team let that check run beside the trial.

Build-specific failures needed build-specific checks. A test that passed against the plain dashboard still failed against the minified dashboard. Testing the fix in the build that failed gave useful evidence; repeating the plain check did not answer the question.

## Fail fast includes reading the failure

A red CI label is not a diagnosis. During v2.1.51, a workflow edit stopped development test shards before they ran any tests. Several trials showed red without producing those test results. The team added a rule to read each Go job's final line for an early stop.

When the culprit was unclear, Release Prep tested candidate merges in parallel on GitHub. In one search, 28 targeted runs completed in 4.8 minutes of elapsed time. That found where the break entered the batch without waiting through a serial search on a local build box. It traded runner work for a shorter wait.

Post-release verification moved earlier as well. Its script already waited for publication, so it could start with the tag push. It no longer needed an agent to remember to start it after the build finished.

## What did not get faster

The third release makes the limits plain. It shipped about a quarter as many tasks as the second, yet took 361 minutes from first CI to publication, compared with 219.

Between its first trial and its final green gate, v2.1.52 spent 160 minutes with no CI running. Late, large changes needed fixes and reviews. About 31 minutes were lost to a GitHub API quota wait. Two already-red trials also kept running retry work for another 23.5 minutes in total.

The packaging workflow was nearly unchanged: about 26 minutes for each of the first two releases and 24 minutes for the third. The auditor treated that small difference as runner noise. A planned cross-build improvement had not reached this release, so it cannot explain the gain.

The next proposals follow those waits: gate large or widely shared changes before picking them, act on a failed gate verdict without waiting for irrelevant retries, and use separate trial branches with one shared CI watcher. Those are proposed cuts, not savings already earned.

The useful change was making the release's waiting visible. Agents could gather, review, test and prepare the next batch at the same time. When that stopped helping, the timing record showed why. A shorter interval between tags was progress; the slower final batch told us where to work next.

---

Alternative titles:

- Shipping More Often With a Team of AI Agents
- What Our Release Clock Taught an AI Coding Team
