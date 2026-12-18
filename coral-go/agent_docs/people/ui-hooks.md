# Help a tool drive the page

## Wait for the page you need

A tool driving Coral’s interface needs to know when the relevant parts are ready. Loading a page is not proof that its agent view or list has finished appearing.

![Overview: help a tool drive the page](img/ui-hooks-overview.svg)

## Name the intended agent

Tell the tool which agent or session you mean. When names repeat, a session identifier avoids choosing the wrong conversation. The pictured Info view is context for that choice, rather than a separate automation control.

## Use the page’s readiness signal

Coral exposes readiness information for tools that drive its page. Your agents should check the parts their next action actually needs, then inspect the visible result. Optional panels need not delay unrelated work.

![An agent Info view used to identify the intended session before driving its page](img/ui-hooks-screen.webp)

## Keep the action bounded

Say what the tool should change and what success looks like. Readiness helps sequence the interaction; it does not grant permission to act or prove that the eventual result is correct.

For the details, switch to Agent.
