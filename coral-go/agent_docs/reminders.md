# Reminders (#19162)

A reminder is a note Coral types to an agent at a time you choose. It stays open until the agent runs `coral-board remind done <id>`, and Coral tells the agent once more if it is still open 15 minutes later.

```
coral-board remind add "Check the soak run" --in 2h
coral-board remind add "Stand-up notes" --weekdays 09:00 --tz Europe/Berlin
coral-board remind add "Weekly catch-up" --weekly "Mon 09:00" --tz Europe/Berlin
coral-board remind add "Look at CI" --every 15m
coral-board remind add "Poll the soak run" --cron "*/10 * * * *"
coral-board remind add "Weekday morning check" --cron "0 9 * * 1-5" --tz Europe/Berlin
coral-board remind list
coral-board remind show <id>
coral-board remind edit <id> "<new text>" --in 2h
coral-board remind done <id>
coral-board remind cancel <id>
```

Times: `--in 2h`, `--at 2026-11-18 09:00` (one time, at most 364 days ahead), `--every 5m|15m|30m|60m`, `--daily HH:mm`, `--weekdays HH:mm`, `--cron "<5 fields>"` (any five-field cron line, for any rhythm the others do not give: `*/10 * * * *` every 10 minutes, `0 */2 * * *` every 2 hours, `0 9 * * 1-5` weekdays at 9; numbers, `*`, `,`, `-` and `/` only, in `--tz` or this computer's zone, and no faster than every 5 minutes; `remind edit` takes it too), `--weekly "Mon 09:00"` (one day a week, `Mon` to `Sun`, then `HH:mm`; uses `--tz` or this computer's time zone, and a week the clocks change still fires at that local time on the wall. If Coral was off when a weekly slot came due, it fires once when Coral starts again).

## Who may do what

- **Set:** the Operator (for any agent), an agent (for itself: at most 20, repeating no faster than every 5 minutes), the team's Orchestrator (for a member, only while the Operator's grant is on: at most 50 per team). Never through Coral Hub.
- **Read:** the agent it is for, and the team's Orchestrator seat, which reads every reminder for its team, the Operator's included.
- **Mark done:** the agent it is for, the seat, the Operator.
- **Cancel:** the Operator and the seat cancel any. An agent cancels only a reminder it set for itself; a reminder the Operator or the Orchestrator set for it is answered `403 not_yours_to_cancel`, and the agent marks it done instead.

## A one-time reminder and a computer that was off

A one-time reminder fires once. If the computer was off at its time, it fires on the next start of Coral (Coral checks for missed one-time reminders each time it polls, not only the scheduler's one-day look-back), however long the computer was off. It does not wait for a yearly schedule line to come round. After it has fired it is switched off; a fired one-time reminder cannot re-arm itself the next year, even if its job is switched on again.

## A task's reminder time (`task add --remind-at`)

`coral-board task add ... --remind-at <time>` keeps working. When the time comes, an open, unparked task's assignee (or the team's Orchestrator when nobody is assigned) is reminded once, within the board's limits, and the reminder goes out as a one-time reminder of origin `task` on the same machinery as the ones above: it shows in `coral-board remind list`, is told after a restart if its minute passed while Coral was off, and is held while the Operator has switched that agent's reminders off (it is told once when they are switched back on). Only the Operator or the team's Orchestrator can cancel it; an agent marks it done with `coral-board remind done <id>`.

## Reminders on a persona (#21184)

A persona (a built-in one, or one saved in the New agent panel; saved ones are the `saved_personas` setting) may carry an optional `reminders` list, which the New agent panel's Reminders step fills in, labelled with the persona's name. It has the shape of a team template role's reminders (#21019): `reminders: [{"text": "...", "kind": "daily", "at": "09:00"}]`, where `kind` is `every` (with `every_minutes`, at least 15), `daily`, `weekdays` or `weekly` (`"at": "Mon 09:00"`), with an optional `timezone` (this computer's when left out) and `no_wake`. At most 5 a persona. Saving a persona checks none of this; each reminder is checked when the agent is created, by the same rules as any reminder (no secret, no sign-in link, 20 active at most per agent).

## From the Operator

You can view, add, or delete reminders from an agent's header (**Reminders** button), the composer **+** menu (**Add to message > Add Reminder**), the right-dock **Info > Reminders** section, the team's **Agents** tab, or **Team settings > Agent reminders**. Each reminder has a **Delete** button (asks **Confirm delete**), and the form (**Instruction**, **Schedule**, **Repeat every**, **Day**, **Date and time** / **Time**, **Save reminder**) adds a one-time reminder (**Once**), a repeating one (**Repeat** every `5 minutes`, `15 minutes`, `30 minutes` or `Hour`; **Daily**; **Weekdays**; or **Weekly** on **Day** `Monday` to `Sunday` at **Time** in this computer's time zone), or a **Custom (cron)** schedule. It is not available through Coral Hub.

## Edit and API

`coral-board remind edit <id>` changes only the supplied text or schedule options. The reminder number and history stay. Editing uses the same permission as cancelling: an agent cannot edit a reminder the Operator or Orchestrator set for it. The refusal is `403 not_yours_to_edit`. Use `done` to acknowledge it.

The local API is `GET|POST /api/reminders`, `GET|PATCH|DELETE /api/reminders/{id}`, and `POST /api/reminders/{id}/done`. An edit is a PATCH; it is not a new reminder. Caller identity and team restrictions still apply.
