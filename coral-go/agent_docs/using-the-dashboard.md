# Using the Dashboard

> Choose models, manage agents and teams, and find controls in the dashboard.

Task-oriented notes on the dashboard controls. Use [Sessions](sessions.md) for the API contracts behind these controls. Screenshots are in the dark theme; the light theme and a phone show the same controls.

## Choose a model and thinking level

**At launch and restart.** In **New agent** (the **Agent** section) and **Restart** (the **Model** section), you can pick **Model** and **Thinking**. Thinking (reasoning effort) offers Low, Medium, High, Extra high and Max for Claude Code and Antigravity, Minimal, Low, Medium, High and Extra high for Codex, Off, Minimal, Low, Medium, High, Extra high and Max for Pi (its `--thinking` option), and None, Minimal, Low, Medium, High, Extra high, Max and Ultra for Hermes, narrowed to the levels the chosen model takes. Plain terminals have no Thinking select.

- **Default** passes nothing, so the CLI uses its own default.
- **Restart** opens on the level the agent was started with and keeps it unless you change it. Choose **Default** to clear it.

**While the agent runs.** Two chips beside the Send button name what the agent runs now: the model chip, for example `Claude · Opus 5.5`, and the thinking chip, for example `High`. They show the model and level of the newest turn, read from the CLI's transcript. Before the agent's first reply the thinking chip shows the level it was *started* with, in italics, as requested. There are no chips for a sleeping or archived agent or a terminal, and a CLI that reports no thinking level has only the model chip.

![The thinking chip's menu, beside the model chip: the levels the model takes, with a check on what runs](docs-img/model-chip-menu.png)

Click the model chip to pick a model, or the thinking chip to pick a level. The model menu lists the models the agent's CLI offers; the thinking menu lists only the levels that model takes.

![The agent's header: the name and team, the git branch, search and pop-out, and the Chat/Terminal switch at the right](docs-img/agent-header.png)

The agent's header does not repeat the model (the chips, the **Details** disclosure and the agent row's hover tip carry it), and it has no folder line: the folder's full path is the hover and keyboard-focus tip on the agent's name (Escape puts it away) and is also in **Details**. The Chat/Terminal switch sits at the right with the actions. It shows the git branch, cut short with an ellipsis when it is long (a worktree's branch can be 60 characters or more): hover it, move to it with Tab, or tap it and the whole name opens in place under the header, without moving any button. On a narrow header the branch is left out.

- **Claude Code switches live.** Coral types the CLI's own `/model` and `/effort` into the agent's terminal once the agent is between turns. The chip you used says `Switching to …` until the transcript confirms it, and shows the CLI's message if it refused. You can keep typing the whole time.
- **Switches after this reply.** You changed it while the agent was in the middle of a turn. Coral waits for the reply to end and never types into the middle of one.
- **Apply with restart.** Shown in the menu for a CLI with no live switch (Codex, Antigravity, Pi: only Claude is checked so far). A Pi agent takes its new model or level when it restarts, and its conversation resumes. The model chip's API answers 409 `needs_restart` for it, naming the restart. Choosing an item opens the Restart dialog with your choice filled in; the dialog is the confirmation.

A second change while one is still pending is refused with a message. The API behind this is `POST /api/sessions/live/{name}/model` in [Sessions](sessions.md).

## See the model and thinking level of an agent

The agent list is one line per agent: its name and what it is doing. The provider, model and thinking level are not on that line; **hover** or **focus** an agent row and its card has **Model** and **Thinking** rows (for example `Claude · Opus 5.5` and `High`), and the open agent's **Details** disclosure has them with the context use. For Claude and Codex they are read from the CLI's own transcript, so they are what the newest turn used. Before an agent's first reply the level is the one it was *started* with, and the card says so (`High (as started)`).

![An agent row's hover card: state, goal, status, branch, model, thinking level and context](docs-img/agent-hover-card.png)

- **Only what is on record.** A plain terminal has none of the three. Pi shows its model and thinking level from its session file, read from its last `model_change`, `thinking_level_change` and turn. Antigravity keeps showing the level it was started with. An agent started with no level shows none until its first reply.
- **Changing them** is done from the chips beside the Send button (see above), not from the list.

## See cost by provider, model and thinking level

In **Analytics**, three tables break the cost down, each one inside the one before: **By Provider** (claude, codex, ...: the totals), **By Model** (a row per provider and model) and **By Thinking Level** (a row per provider, model and level). All three have Requests, Input, Output, Cache Read, Cache Write, Cost and **Share** (the row's share of the cost); in the thinking table Requests is **Calls**, because that breakdown counts calls, not sessions.

The **By Thinking Level** table has a row per provider, model and level.

![The By Thinking Level table, with Not reported rows dimmed](docs-img/cost-by-thinking.png)

- **Thinking** is the number of tokens the CLI reported for thinking. It is shown apart and is not added to any total.
- **Share** is the row's share of the cost.
- **Not reported** (dimmed) in the Thinking level column is usage whose turn recorded no level: a CLI that writes none (Antigravity, Pi), turns that recorded none, and everything from before levels were tracked. Each model has its own: that model's total less what is tracked for it. It is never the level an agent was launched with. **Not reported** in the Model column is usage from before the model was kept with the levels, and calls that named none.
- Click a column heading to sort. **Provider**, **Model** and **Thinking level** also have a filter (the small icon beside the name). On a phone the tables scroll sideways inside their card, and Cost and Share come right after the columns that name the row: in By Thinking Level those are Model and Thinking level, and Provider follows Share.

The numbers come from `by_agent_type`, `by_model` and `by_thinking` in [Token Usage](token-usage.md).

## Export cost as CSV and read Limit waits

On the **Analytics** Overview page, the top bar has the time range select, the **Team** select (**All teams** or one team), **Refresh** and **Export CSV**.

**Export CSV.** Press **Export CSV** to open the **Export cost as CSV** dialog:

- Pick **By task** (`Task`, `Task ID`, `Team`, `Status`, `Agent`, `Started`, `Finished`, `Cost (USD)`, `New input tokens`, `Output tokens`, `Cache read tokens`, `Cache write tokens`) or **By goal** (`Goal`, `Goal ID`, `Tasks`, `Cost (USD)`, `New input tokens`, `Output tokens`, `Cache read tokens`, `Cache write tokens`).
- Press **Download CSV** (or **Cancel**). The browser builds the file from the rows of the **By task** or **By goal** table for the chosen time range and team, with a `Total` row matching the page's **Total cost**, and downloads `coral-cost-by-<task|goal>-<period>[-<team>]-<YYYY-MM-DD>.csv`. When a team is selected in **Team**, only that team's tasks are included.

**Limit waits.** On this computer's dashboard (not through Coral Hub), the **Limit waits** card on the **Analytics** Overview counts how often an agent was stopped by its vendor's usage limit and how it resumed, per agent and day:

- Three summary counts: **limit waits**, **resumed at reset** and **resumed early** (*"Early" means Coral or you resumed the agent before the reset time the vendor gave.*).
- A table (**Limit waits per agent and day**) with columns **Agent**, **Day**, **Waits**, **At reset** and **Early**. A wait is counted on the local day it started. Every agent of the team seen on a day that had a wait is listed, with `0` when that agent had no waits. Use the **Team** select in the top bar to filter the card to one team.

## Start a team from a solo template

In the **New team** dialog (**Members** step, under **Start from a template**), the picker starts with **Default team**, **Research and write-up**, and a **More ▾** menu of the other built-in and saved templates. Each template shows its name, a short blurb, its member count, and its roles (`<N> members · <roles>`). Alongside **Coding Team**, **Consumer Research** and **Dungeon Master**, five three-role templates are built for one person:

- **Overnight run** (`Orchestrator`, `Builder`, `Checker`): *A planner, a builder and a checker work your goal through the night. You leave a goal at night; a morning summary waits in Needs you.* Launches with a daily `07:30` morning-summary reminder on the `Orchestrator`.
- **Builder and reviewer** (`Orchestrator`, `Builder`, `Reviewer`): *One agent writes the change and an agent from another vendor reviews it. You give the goal and approve every change before it lands.*
- **Bug sweep** (`Orchestrator`, `Reproducer`, `Fixer`): *One agent works through your issue list, one reproduces each bug and one fixes it. You point it at the issue list and read the daily summary of fixed and stuck items.* Launches with a daily `17:00` summary reminder on the `Orchestrator`.
- **Docs and tests catch-up** (`Orchestrator`, `Test Writer`, `Docs Writer`): *A tests writer and a docs writer cover the code that changed this week. You get a weekly catch-up and review what it adds before it lands.* Launches with a weekly Monday `09:00` reminder on the `Orchestrator`.
- **Research and write-up** (`Orchestrator`, `Researcher`, `Writer`): *A researcher gathers sources and a writer turns them into one report. You give the question and review the report before it is final.*

You can also add or cancel reminders on any agent from the **Agents** tab of a team's page: open the agent's reminders editor, fill in **Instruction**, choose **Schedule** (**Once**, **Repeat**, **Daily**, **Weekdays** or **Weekly**), pick **Repeat every** or **Day** (`Monday` to `Sunday`) and **Date and time** / **Time** (in this computer's time zone), and press **Save reminder**.

## Warn when a review is too big

In Team settings (**More > Settings** on a team's page, or **⋯ > Team settings** in the sidebar), open **Review size guard** (this computer only, not through Coral Hub). It is **off by default** and never blocks a review automatically:

- **Warn when a change is too big to review**: turns the warning on. Set at least one limit below.
- **Lines changed over** and **Files changed over**: whole numbers (`0` to `1,000,000` lines; `0` to `100,000` files). Either limit warns; leave one empty to use only the other.
- **Skip these paths (not counted)**: comma-separated path patterns (for example `*.lock, **/generated/**`; `*`, `?` and `**` work).
- **Over the limit**: **Warn: show a banner** (the default), **Send back: ask the author to split**, or **Split: the Orchestrator files follow-ups** (*Warn is the default. Send back and Split add a button to the banner; nothing happens until someone presses it.*).
- **Applies to**: **Whole team** or **Only these roles** (then pick one or more **Roles**).

When a task in review is over a limit for its author's role, the task page shows a **Large change.** banner above the task facts with the line and file counts, the team's limit, and any skipped lines and files:

- In **Warn** mode, the banner ends with: *This is a warning only. You can still review and approve it.*
- In **Send back** mode (*Your team sends a change this size back to its author.* / *You can still approve it.*), the banner includes **Send back to author**. Pressing it opens **Send back to `<author>`?** with an editable **Note to the author** pre-filled with the change's size and limit; **Send back** returns the task to its author in `pending` and tells them on the board.
- In **Split** mode (*Your team splits a change this size into follow-up tasks.* / *You can still approve it.*), the banner includes **Split into follow-ups**. Pressing it opens **Split `#<id>` into follow-ups?**; **Ask the Orchestrator to split** asks the team's Orchestrator on the board to file follow-up tasks under the limit while the review stays open.

## Turn on the team health monitor

A team's health check is **on by default** (a team that turned it off keeps it off). While it is on, Coral checks in on the team every few minutes (10 by default, 5 to 1440 in settings) to spot stuck or idle agents, and types one summary into one person's terminal: the orchestrator unless you pick another team member. It says who is idle, stuck or waiting, and what changed. **It uses tokens each time**, because the recipient's agent reads and answers it.

![Two teams in the agent list: the health icon is on, beside each team's info button](docs-img/team-health.png)

- **Health check status** is in the team's **⋯** menu (**Health check**, shown when enabled, opening the **Health check** tab of Team settings) and in Team settings itself (**More > Settings** on the team's page, or **⋯ > Team settings**). There is no health check entry where the list carries no state (Coral Hub).
- **Turn it off or on** in the Health check tab of Team settings (**Send a health check to this team**). It is on for a new team, and a quiet team hears little: a check goes out only when something changed, so an orchestrator alone gets none and a new team of three gets one or two in its first hour.
- **Also in that tab:** how often, who receives it, whether to post a short line when nothing needs attention, and each automatic rule (nudge an idle agent to claim its work, ask a quiet agent for a status, report a held delivery). Those rules act only while the check is on. Handing a review to the default reviewers works whether or not it is on.

A separate switch, **Team health checks** in Settings > Teams and Chief, is on by default and is read when Coral starts: turning it off stops the background monitor for every team, and each team's Health check tab then says it needs that switch, with a link to Settings. See [Teams](teams.md#board-health-monitor-setting).

## Filter and sort the agent list

The **Group and filter** button beside the search box opens a panel in place (not a pop-up).

![The Display options panel under the search box: State, Board and Sort, and the agent count](docs-img/display-options.png)

- **State** (Needs input, Working, Idle, Asleep), **Board**, **Computer** (when other computers are connected) and **Sort** (List order, Name, Recent activity, Cost), then the count ("4 of 10 agents") and **Clear filters**.
- **Show computer** is one more switch in the panel, shown when another computer is connected.
- **Group by** has three check boxes, **Computer**, **Team** and **Task**. **Team** and **Task** are ticked until you choose otherwise (a browser that picked a grouping before the boxes keeps it). Ticked ones nest in that order: a header per computer (when two or more are connected), then each team, then **On a task** and **No task** inside it (an agent is on a task when it is the assignee of an open board task; a row shows `#number title`, and `queued` when the task has not started). None ticked is the list by status.
- **Active filters** are indicated by a dot on the **Group and filter** button; open the panel to see the active filters, the filtered count, and **Clear filters**.
- **Escape** closes the panel and returns to its button. Whether it is open is remembered in this browser. On a phone the same panel is in the Agents page header.

## A team's page and its Board

A team's page has the tabs **Goals**, **Needs you**, **Agents**, **Tasks**, **Artifacts**, **Knowledge**, **Board**, **Branches** and **Linked teams**; team settings open as a modal from **More > Settings** (or **⋯ > Team settings** in the sidebar). **Board** is the team's message board (the place agents write to with `coral-board`): its messages, a search field ("Search the board"), a **More board actions** menu (jump to the first or the latest message) and the box that sends a message to the team. An agent that is part of a team has the same board in its own page, as the **Board** tab of the right-hand sidebar. (Both were called Messages and Board Chat before; a link to the old tab opens the Board.)

**Replies on the Board.** A message with replies shows each reply under it with its sender, its time and an **Open reply** button that jumps to it, and the reply's full text, not a one-line snippet. A long reply is cut short with **Show more**, and **Show less** folds it again.

## Sectioned dialogs

**Restart**, **New agent**, **New team** and a team's agent dialog share one layout: a list of sections on the left (a selector at the top on a phone or at large text), one section at a time on the right, and a footer with the buttons that is always in view.

![The New agent dialog on its Agent section](docs-img/dialog-sections.png)

- **Restart:** Persona (optional), then **Model**, **Permissions** and **Advanced**. **New agent** has three steps: **Where it launches**, **Persona**, then **Agent**, **Permissions**, **Advanced** and **Reminders** on the last (the model and thinking level are on **Agent**). **New team:** **Name & folder**, **Members** and **Launch options**. A team member's dialog has **Persona**, **Agent**, **Permissions** and **Advanced**.
- Moving between sections keeps what you typed. The arrow keys, Home and End move through the list and open the section; Tab goes from the list into the open section. A section holding a field with a problem is marked in the list.

## Pasted images show a thumbnail

When you paste or attach an image in the message box and send it, its chip in the chat shows a small thumbnail (48 px) next to the file name. Click it to open the image in the Preview pane. The agent is typed the image's `coral://artifacts/<hex>` link (never the local path) and one hint with the exact `coral-agent artifact download <link>` command to run before reading it; the chat's chip then reads "Pasted image".

- It is shown for images Coral stored in its uploads folder on the agent's computer, and for images pasted into a Claude or Codex conversation, which Coral reads from the agent's own transcript (PNG, JPEG, GIF and WebP). A file the agent only names stays a plain name.
- **Through Coral Hub:** an image pasted in the dashboard shows as a thumbnail only for the computer's owner (every artifact read through the hub is the owner's alone, #5575); for anyone else, and for a thumbnail read from a Claude or Codex transcript or from an upload that has no shared copy, the chip keeps its name. An agent token reads only its own session's and its board's chat images.

## Answer tasks and read whole messages in the Inbox

The **Inbox** sidebar lists **Needs you** (agents waiting for you, plus open tasks assigned to you when **Show tasks** is toggled), **Goals**, **Artifacts**, **Saved** and **Activity**, followed by the Chats folders (**All chats**, **Starred**, etc.).

**A question to you is shown where it stands.** In Needs you a row for an agent's question wraps the first 500 characters of it, on a wide screen with the asker on the first line and the question under it, and on a phone across the card; a longer question ends in an ellipsis and has **Show all** after it, which opens every word the list carries in the row (up to 4096 characters, with any hidden characters written out; a question cut at that says so) and turns into **Show less**; **Answer** opens the whole of it too. A waiting agent's question is whole on its phone card too, and so is each choice it offers: a choice wraps at its words (up to the same 500 characters) instead of ending in an ellipsis, its button grows with it (44 px high at least), and its full text is in the button's name.

**Needs you's footer is short.** When a computer trims the list, it shows one quiet line: *Showing `<shown>` of `<total>`[+]. Use Filters to narrow it.* (or *Narrow the filters further.* when a filter is already active). Runs that finished since you looked are not announced there: they stay in **Automations > Recent runs**. The alert offer is not there either: alerts are in **Settings > Notifications**, and the one-time offer remains.

**Request changes through Coral Hub** is one request. Your words must be 1 to 500 characters: over that Coral says *Keep it to 500 characters: it is N. Your words are still here.* and sends nothing. The toast says what happened. Normally it says whether the agent was asked or told. While the Hub keeps comment writes closed, the decision you sent with your words is the whole request, and the toast says whether your words reached the file: *Changes requested. Your words are on the file.* when they did, otherwise *Changes requested. Your words were not added to the thread: this Hub does not carry comments yet, so the agent was not told.*

**Welcome items** on a new install are dismissed one at a time, like any other row; there is no Hide all. An install that hid them all earlier still sees none.

**Remove from Needs you** is the second step for a request the agent made itself that you dismissed and that is still waiting (the answer Coral was waiting for never came): it takes the row out of Needs you and out of its count. *Hides this request from Needs you. Nothing is sent to the agent.* It sends nothing to the agent, types nothing in its terminal and does not release messages being held for it. Dismiss the request first; only a request the agent made itself can be removed. Through Coral Hub it is offered only to the computer's owner, for a computer on v2.0.60 or later.

**Codex's "Approaching rate limits" notice** can be answered from its Needs you row, on your own dashboard (not through Coral Hub): the row shows all three choices. **Switch to <model>** and **Keep current model (never show again)** ask once more first (*Switch this agent to <model>? It changes the model the agent runs with.* and *This stops the reminder for good.*), with **Never show again** as the confirming button for the second; **Keep current model** needs no confirmation. If the notice has changed by the time you answer, Coral types nothing (409 `rate_limit_changed`).

**Approving or denying a file through Coral Hub** also settles the file's earlier versions, as it does on this computer. If Coral cannot clear some of the earlier versions, your decision still goes through, and those versions stay in Needs you until you decide on them.

**Grouping and toolbar controls.** In **Needs you**, the toolbar offers **Group by goal** and **Show tasks**. In **Waiting on an agent**, **Group by** offers **Agent**, **Goal**, or **None**. In **Activity**, **Group by** offers **Day**, **Goal**, or **Goal & task**. Coral keeps your choices in this browser.

**Needs you** also lists a scheduled job or workflow run that failed and that you have not opened: press **Open** to go to its page, or **Dismiss** to clear it. Automations has a **Recent runs** folder with every run, newest first and a dot before each finished run you have not opened; opening a run (here, on your phone or in another tab) clears its dot everywhere.

**Goals** lists the goals of every team by state. The **Done** list reads up to 100 finished goals from each computer, oldest first; when a computer sent that many, the page says so (*Each computer shows up to 100 finished goals, oldest first. Newer goals may be missing when this limit is reached.*).

**Tasks for you** (shown in **Needs you** when **Show tasks** is toggled) lists the open tasks that an agent assigned to you, the Operator, on any board of this computer: its title, the board, its priority and how long ago it changed, newest first. Press a task to open it in place and press it again to close it.

- An open task shows who it is from and its status, an **Open the task** link (to that task's board), its full text, and a reply box named for the task.
- **Send reply** posts your reply on the task's thread and tells the agent who created it. It says what happened in words: *Reply sent. Orchestrator notified.*, or *Reply saved on the board, but the agent could not be notified* (for example, when that agent has ended). **A reply does not complete or change the task.** Use the task's own controls for that.
- A draft you have not sent stays while you open and close the task or move between tabs, and is dropped when you sign out or close the page. It is never written to the browser's storage.

The text of a task or message is shown as formatted text and nothing else: headings, lists, bold and code, and links that start with `http`, `https` or `mailto`, with the site's name shown next to them. Raw HTML, scripts and images in the text are shown as plain text or left out, whoever wrote it. A `coral://artifacts/…` link is a working link only when that [artifact](artifacts.md) exists on this computer and you may open it; otherwise it stays as text.

**Saved for later** items show a snippet in the table; opening one shows the whole text of the message at once, on its page in the Inbox or in the sheet over an agent's panel, and a long message scrolls there. When the full text cannot be shown it says why: the message was deleted (only the snippet is left), its agent ended on another server so it cannot be read from here, or it is too long to show. A very long message is shown in part, and says so.

**What Coral keeps about who made a commit.** To credit a commit to the agent that made it (the Analytics view's tokens per commit), the git poller records the commit's author name and the git identity configured in the checkout, each with a short pseudonym of the email address: a keyed hash (HMAC-SHA256, 16 hex characters) made with this install's master key, so it cannot be recomputed from a copy of the database and the address itself is never stored. A commit is credited only to a session whose agent name, configured name or pseudonym matches its author. Rotating the master key changes every pseudonym: older commits then match by name only. If the key cannot be read, no pseudonym is stored and names alone match.
