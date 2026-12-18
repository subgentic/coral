# Understand a live connection

## Connect the view to the work

Coral uses live connections for parts of the dashboard, including agent activity and the terminal. The picture shows a seeded agent conversation as an example of the view those connections support, not a protocol trace.

![Overview: understand a live connection](img/websockets-overview.svg)

## Separate connection from completion

A live view means updates can arrive. It does not mean your agent has finished or that every requested action succeeded. Read the status and the actual result before repeating a request.

## Check access when connecting tools

A tool needs the identity allowed for the particular connection. Origin and host checks still apply; localhost is not a universal bypass. The terminal stream specifically refuses agent tokens, so your agents should not try to reuse them there.

![A seeded agent Chat view illustrating the dashboard supported by live connections](img/websockets-screen.webp)

## Recover with context

If updates stop, check the connection and session you opened. Avoid sending the same action repeatedly while its delivery is uncertain. The Agent page describes connection limits, replay rules and the supported message formats.

For the details, switch to Agent.
