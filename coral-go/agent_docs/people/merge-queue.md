# Hand approved changes to a lander

## Make the handoff visible

A merge queue helps a team pass reviewed changes to the person or role responsible for landing them. It keeps the change, its task and its approval evidence together.

![Overview of hand approved changes to a lander](img/merge-queue-overview.svg)

## Review the actual revision

Approval applies to the particular patch that was checked. If the change is revised, its earlier approval is not proof that the new bytes are approved.

## Keep landing deliberate

Coral records the queue and its state. It does not apply or push a patch for you. The lander still inspects the change and uses the project’s normal tools.

![A repository queue showing approved changes waiting, landed and released](img/merges-screen.webp)

## Follow through to the release

Waiting, landed and released are different states. Check the recorded evidence for each transition rather than treating review approval as proof that your change is already shipped.

For the details, switch to Agent.
