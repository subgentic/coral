package background

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/typedcensus"
)

// The census of every notice this package types into an agent's terminal (goal #7, #378), as the routes package has its own: with plain
// labels and with typedcensus.Hostile in every label, each starts with a fixed opener, gains nothing a shell acts on, and passes
// PowerShell's own parser. A new typed notice belongs here.
func TestTypedNoticeCensus(t *testing.T) {
	h := typedcensus.Hostile
	at := time.Date(2026, 10, 29, 9, 0, 0, 0, time.UTC)
	composed := "Since 08:00: 2 tasks completed. Waiting: Backend Dev on #12 (said \"" + h + "\")."
	cases := []typedcensus.Case{
		typedcensus.C("board nudge", nudgeText("b-team", false), nudgeText(h, false)),
		typedcensus.C("board nudge, health", nudgeText("b-team", true), nudgeText(h, true)),
		typedcensus.C("mention re-nudge", mentionRenudgeText("Lead Developer", 1, at), mentionRenudgeText(h, 1, at)),
		typedcensus.C("mention re-nudge, several", mentionRenudgeText("Lead Developer", 3, at), mentionRenudgeText(h, 3, at)),
		typedcensus.C("question reminder", askReminderText("Lead Developer", 20, 31), askReminderText(h, 20, 31)),
		typedcensus.C("claim nudge", claimNudgeText(12, nil), claimNudgeText(12, nil)),
		typedcensus.C("claim nudge naming outputs", claimNudgeText(12, []string{"fix commit", "report"}), claimNudgeText(12, []string{h, "report"})),
		typedcensus.C("claim nudge, outputs past the cap", claimNudgeText(12, []string{"a", "b", "c", "d"}), claimNudgeText(12, []string{h, h, h, h})),
		typedcensus.C("status nudge", statusNudgeText(12, 30), statusNudgeText(12, 30)),
		typedcensus.C("task reminder", taskReminderText(12, at), taskReminderText(12, at)),
		typedcensus.C("task start window", taskWindowText(12), taskWindowText(12)),                           // a fixed template with a task number only (#29401)
		typedcensus.C("task handoff deadline", taskDeadlineText(12, "Dev", at), taskDeadlineText(12, h, at)), // the owner's name goes through teamhealth.Name (#29401)
		typedcensus.C("custom check line", Notice("stale-prs", "PR 14 open 26 h"), Notice("stale-prs", h)),   // a check's text is data: redacted, cleaned, typed (#20137)
		typedcensus.C("goal done nudge", goalDoneNudgeText(12, "nothing"), goalDoneNudgeText(12, "nothing")),
		typedcensus.C("goal done close", goalDoneNudgeText(12, "close"), goalDoneNudgeText(12, "close")),
		typedcensus.C("goal done ask", goalDoneNudgeText(12, "ask"), goalDoneNudgeText(12, "ask")), // a fixed template with the goal's number only (#12161)
		typedcensus.C("team health check", typedHealthCheck("Since 08:00: 2 tasks completed. Waiting: Backend Dev on #12."), typedHealthCheck(composed)),
		typedcensus.C("team health check, roster form", typedHealthCheck("[Coral health check] 08:00Z · 3 agents"), typedHealthCheck("[Coral health check] 08:00Z · "+h)),
		typedcensus.C("health line to a member", typedHealthLine("you have 2 tasks off the books"), typedHealthLine(h)),
		typedcensus.C("the monitor's deliver, a check", typedHealth("Since 08:00: fine."), typedHealth(composed)),
		typedcensus.C("stale-task sweep", typedHealth(staleSample("a task title")), typedHealth(staleSample(h))), // the sweep's text, a task title in it (#14863)
		typedcensus.C("limit reset resume", limitResumeText, limitResumeText),                                    // one fixed notice, nothing from an agent or a task (#20691)
		typedcensus.C("context cleared, next task", clearedText(12), clearedText(12)),                            // a fixed template with a task number only (#14849)
		typedcensus.C("context cleared, no next task", clearedText(0), clearedText(0)),
		typedcensus.C("context cleared, handoff asked", askHandoffText(), askHandoffText()),
		typedcensus.C("context cleared, handoff note", handoffText("a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"), handoffText("a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90")), // the digest is Coral's own, 64 hex
		typedcensus.C("the monitor's deliver, a member's line", typedHealth("[Coral health] 2 tasks off the books"), typedHealth("[Coral health] "+h)),
	}
	typedcensus.Run(t, cases)
}

// The cross-board hint is by reference: the sender's board name, which that board chose, is never typed (goal #7).
func TestTheCrossBoardHintNamesNoBoard(t *testing.T) {
	b, err := os.ReadFile("notifier.go")
	require.NoError(t, err)
	src := string(b)
	assert.Contains(t, src, `is from another board; 'coral-board read' shows how to answer it.`)
	assert.NotContains(t, src, "m.ReplyWith)", "the reply line (CrossReplyLine) is shown by coral-board read, not typed")
	assert.True(t, strings.HasPrefix(typedHealthCheck("Since 08:00: fine."), "[Coral health check] Since 08:00: fine"), typedHealthCheck("Since 08:00: fine."))
}

// Every call in this package that types text into an agent's terminal, and where its text comes from (Security on goal #7). A new call
// fails here until its text comes from a census builder and it is listed.
func TestEveryTypedSenderIsInTheCensus(t *testing.T) {
	typedcensus.CheckSites(t, ".", []typedcensus.Site{
		typedcensus.S("agent_exited.go", `rt.SendInput(ctx, terminalinput.Coral, name, text)`, 1, "deliverAutomatedIfWanted's own send: types the text of its callers, listed here"),
		typedcensus.S("agent_exited.go", `text, what, requireInputBox, mention, nil)`, 1, "deliverAutomated: forwards the text of the callers listed here"),
		typedcensus.S("board_health.go", `typedHealth(text), "health check"`, 1, "the monitor's deliver: everything it types goes through typedHealth (census: team health check, health line)"),
		typedcensus.S("board_health.go", `"health-check:"+project, text)`, 1, "the check, through the monitor's deliver (typedHealth)"),
		typedcensus.S("board_health_stale.go", `"stale-sweep:"+project, text)`, 1, "the stale-task sweep (#14863), through the monitor's deliver (typedHealth); its task titles come through teamhealth.ShownText (census: stale-task sweep)"),
		typedcensus.S("board_health_offbooks.go", `"[Coral health] "+detail)`, 1, "a member's line, through the monitor's deliver (typedHealth)"),
		typedcensus.S("context_compact.go", `c.deliver(ctx, a, command)`, 1, "exception (#14849): the CLI's own /compact or /clear, one fixed line with nothing from a task, message or transcript in it (TestTheCompactLineIsFixedAndHoldsNothingAShellActsOn); a slash command cannot start with a notice opener, so it is typed only where the CLI is the foreground (deliverCommand's exited-agent and terminal-agent checks)"),
		typedcensus.S("context_compact.go", `c.deliver(ctx, a, askHandoffText())`, 1, "the one fixed line that asks an agent for its handoff note: askHandoffText, in the census (context cleared, handoff asked)"),
		typedcensus.S("context_compact.go", `c.deliver(ctx, a, clearCommand(a.AgentType))`, 1, "the /clear of an agent whose handoff note is stored: the CLI's own command, one fixed line (see the compact exception above)"),
		typedcensus.S("context_compact.go", `c.deliver(ctx, a, p.text)`, 1, "the cleared agent's one line: clearedText, in the census (context cleared)"),
		typedcensus.S("context_compact.go", `rt.SendInput(ctx, terminalinput.Coral, name, text)`, 1, "deliverCommand's own send: types the fixed compact line, listed above"),
		typedcensus.S("health_custom_checks.go", `board.OneLine(text), "health check"`, 1, "the custom checks' deliver: forwards Notice (census: custom check line), never a script's own words"),
		typedcensus.S("health_custom_checks.go", `hc.Project, hc.Name), text)`, 1, "a custom check's line, built by Notice (census: custom check line): a fixed opener, redacted and cleaned text, typed through board.TypedText"),
		typedcensus.S("health_limit.go", `deliver(ctx, a, key, text)`, 1, "sendUnlessBlocked: forwards the text of the callers listed here"),
		typedcensus.S("health_nudges.go", `board.OneLine(text), "health nudge"`, 1, "the nudges' deliver: forwards the builders below"),
		typedcensus.S("health_nudges.go", `claimNudgeText(`, 1, "census"),
		typedcensus.S("health_review_reopen.go", `claimNudgeText(`, 1, "census: the claim nudge's fixed text (a task number only), for a review task in a reviewer's queue (#19910)"),
		typedcensus.S("health_nudges.go", `statusNudgeText(`, 1, "census"),
		typedcensus.S("health_nudges.go", `mentionRenudgeText(`, 1, "census"),
		typedcensus.S("health_nudges.go", `askReminderText(`, 1, "census"),
		typedcensus.S("health_nudges_goal_done.go", `goalDoneNudgeText(`, 1, "census"),
		typedcensus.S("health_remind.go", `board.OneLine(text), "task reminder"`, 1, "the reminders' deliver: forwards taskReminderText"),
		typedcensus.S("health_remind.go", `taskReminderText(`, 1, "census"),
		typedcensus.S("task_schedule.go", `"task-schedule:%s:%d", project, id), text)`, 1, "the start window and the missed handoff deadline: taskWindowText and taskDeadlineText, in the census (task start window, task handoff deadline) (#29401)"),
		typedcensus.S("limit_resume.go", `text, "limit reset resume", false, false)`, 1, "the limit resumer's own send: forwards limitResumeText, in the census (limit reset resume)"),
		typedcensus.S("limit_resume.go", `r.deliver(ctx, p.a, limitResumeText)`, 1, "the resume of an agent whose limit reset: limitResumeText, in the census (limit reset resume)"),
		typedcensus.S("launcher.go", `prompt, "initial prompt"`, 1, "exception: the launch's own prompt (the person's, or a scheduled job's), the agent's first input"),
		typedcensus.S("notifier.go", `deliver()`, 2, "the nudge's own closure: types nudgeText and the cross-board hint (census: board nudge)"),
		typedcensus.S("notifier.go", `text, what, requireInputBox, mention, wanted)`, 1, "deliverNudge: forwards nudgeText (census: board nudge)"),
		typedcensus.S("remote_poller.go", `board.OneLine(nudge), "remote board nudge"`, 1, "fixed text with a count, the same sentence as nudgeText's (census: board nudge)"),
	})
}

// staleSample is a stale-task sweep with one task whose title is title, for the census.
func staleSample(title string) string {
	now := time.Date(2026, 10, 29, 9, 0, 0, 0, time.UTC)
	who := "Dev"
	text, _ := staleSweepText(staleInput{Now: now, Title: func(s string) string { return s },
		Open: []board.Task{{ID: 12, Title: title, Status: "pending", AssignedTo: &who, CreatedAt: now.Add(-5 * 24 * time.Hour).Format(time.RFC3339)}}})
	return text
}
