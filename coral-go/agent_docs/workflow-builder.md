# Workflow builder

Help the Operator turn a recurring or multi-step process into a workflow definition. A workflow is a saved ordered set of shell and agent steps; a scheduled job can trigger one on a cron schedule.

## Agent access

An agent session cannot read or change workflow definitions, runs, or scheduled jobs. The workflow and scheduled-job APIs, including their read routes, reject an agent session token with `403 forbidden_for_agent`. The `coral-board workflow` commands are Operator-only too.

You can inspect this Coral's agent documentation with:

```sh
coral-agent docs workflows
coral-agent docs scheduled-jobs
coral-agent docs hooks
```

Draft a proposed definition or plan in your response, then ask the Operator to create or trigger it. Do not use an Operator API key or run workflow commands from the agent session.

## Gather the workflow requirements

Before drafting, identify:

- What starts the workflow: an Operator trigger or a scheduled job.
- The repository path and base branch, if the workflow uses a worktree.
- The ordered steps, each step's `shell` command or `agent` prompt, and which agent type an agent step uses.
- What should happen when a step fails, what each step should save for later steps, and the maximum run duration.
- Any hooks, notifications, or team-board identity the Operator wants.

Keep credentials out of prompts and checked-in workflow files. Explain commands that make external or irreversible changes and ask the Operator to confirm those effects before proposing them as an enabled step.

## Validate the draft

Check field names, step types, template variables, hook events, and limits in [Workflows](workflows.md). For recurring execution, check the cron expression, timezone, and job fields in [Scheduled Jobs](scheduled-jobs.md). For work that needs a persistent owner, dependencies, or review, use a board task instead of a one-shot task job; see [Task workflows](task-workflows.md).

Return the proposed JSON or numbered steps to the Operator with assumptions and expected effects. The Operator creates, tests, updates, and schedules the workflow through the dashboard or Operator-only commands.
