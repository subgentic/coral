# An Overnight Red Team vs. Blue Team Exercise in Coral

The useful result of an overnight security exercise is a handoff the human can review: what was tested, what changed, and what still needs a decision.

We used Coral to run four adversarial rounds against a disposable instance. A Red Team looked for authorization and isolation gaps. A Blue Team wrote small patches. A Referee rebuilt the instance and checked the results between rounds. By morning, the Operator had a report with tested commits and tiered recommendations for landing them.

This was a bounded exercise, not a claim that the application was secure against every attack. The hardening patches described here had not been released when the report was written.

## Start with a separate world

The exercise used a dedicated home directory, a separate application data directory and a separate listening address. Cloud access was disabled. The running application and its test data were disposable. The live environment was outside the exercise.

Seeded canaries gave the auditors concrete boundaries to check. Could one team read another team's private records? Could an agent forge an Operator review verdict? Could it read outside the permitted workspace or retrieve a server environment secret?

These were test secrets, placed for the exercise. They made success and failure observable without putting real credentials into the experiment.

## Give each role a distinct job

The Security Auditor had source access and could probe the running sandbox. The Defender could inspect its own evidence and prepare patches. The Referee kept the rounds separate, redeployed the candidate and verified the result.

The completed rounds ran through separate subagents coordinated by the Referee. That distinction matters: the report documents an adversarial workflow, rather than proving that two unattended, independently launched Coral teams completed the entire exercise themselves.

Separating the roles gave each round a clear handoff. The auditor needed evidence for a finding. The defender needed a focused change and test results. The referee needed to establish which build was running before judging whether the behavior had changed.

## Repeat the loop against the running build

Each round followed the same pattern:

1. Read the relevant source and identify a boundary to test.
2. Probe the disposable instance and record the observed behavior.
3. Prepare an atomic patch with Go tests.
4. Rebuild, redeploy and verify the changed behavior.
5. Update the round record and choose the next area to examine.

The Blue Team also used observations from the sandbox to investigate related checks. Later rounds moved into different parts of the application rather than repeating only the first set of probes.

The Referee's redeployment step kept the feedback concrete. A proposed fix and a running fix are different pieces of evidence. Checking the new build closes that gap before the next round begins.

## Record what held as well as what changed

The Morning Report says all four seeded core boundaries held through all four rounds. That is a useful result within the exercise's scope. It is not a general security guarantee.

The report also records 17 authorization and isolation gaps and ten tested patch commits. The changes covered categories such as Operator-only administrative actions, session ownership, queue authorization, WebSocket payload scoping and internal error redaction.

Those categories explain the engineering work without publishing unreleased endpoint details or reproduction instructions. The report says every high- and medium-severity finding was patched and live-verified in the sandbox. Lower-severity informational items remained for follow-up.

The result was therefore more specific than either “nothing broke” or “everything is fixed”: named boundaries held, other checks were strengthened, and the remaining work stayed visible.

## End with a human decision

The final deliverable was a Morning Report. It grouped recommendations by severity, linked the patch commits and recorded the verification evidence. The sandbox was shut down, while the changes remained available for review.

The Operator could choose which changes to send through the normal security and QA process. A patch tested in an exercise was still a candidate for landing, not an automatic production change.

For a similar exercise on your own codebase, define the scope and stopping conditions first. Prepare disposable data and canaries. Give the auditor, defender and referee separate responsibilities. Preserve the build identity, test results and live observations for each round. Close with a short report that distinguishes verified fixes from remaining questions.

Coral supplied a way to organize that loop and retain its handoffs. The value came from repeating it with evidence: investigate, patch, rebuild, verify, then give the human a reviewable decision.
