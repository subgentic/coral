# Know what starts automatically

## Treat a hook as a command

A hook runs when a supported event happens, such as a workflow step or an agent event. It can do work outside the conversation. Read the command and its purpose before enabling or trusting it.

![Overview: know what starts automatically](img/hooks-overview.svg)

## Check which kind you have

Workflow hooks and provider hooks have different events and environments. Instructions that work for one are not automatically valid for another. Ask your agents to identify the exact hook and the event that triggers it.

## Understand the trust choice

The pictured Codex setting concerns review of Coral’s own installed hooks. Trusting those exact commands does not mean every repository or personal hook is trusted. Leave the review step in place until you understand the effect.

![Providers settings showing Codex’s review setting for Coral hooks](img/hooks-screen.webp)

## Keep the result visible

Ask for the hook’s output and how failures are reported. If a hook stops working, inspect the command and its environment before repeating the action that triggered it.

For the details, switch to Agent.
