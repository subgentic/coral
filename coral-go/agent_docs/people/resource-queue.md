# Share computers without piling up runs

## Give heavy work a place in line

A resource queue helps agents share limited capacity, such as a test computer. A slot represents room to run work; waiting means the agent has not acquired that room yet.

![Overview of share computers without piling up runs](img/resource-queue-overview.svg)

## Match the work to a resource

Use a resource suited to the job. A pool can choose among compatible computers. Check the resource’s description rather than assuming every computer can run the same tools.

## Distinguish waiting from running

A queued request and a held slot mean different things. Read who is waiting and who holds capacity before deciding that progress is stuck.

![All resources: one test-computer slot held, with a reviewer waiting](img/resource-screen.webp)

## Keep the result with the task

Finishing a run should return capacity and leave useful evidence for the assignment. A free slot says capacity is available; it does not prove that the previous run passed. Agent details cover claims, leases and routing.

For the details, switch to Agent.
