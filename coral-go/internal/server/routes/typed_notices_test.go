package routes

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/typedcensus"
)

// The census of every notice this package types into an agent's terminal (goal #7, #378): each one, with plain labels and with
// typedcensus.Hostile in every label, starts with a fixed opener, gains nothing a shell acts on from its labels, and passes PowerShell's
// own parser with no command but the opener. A new typed notice belongs here.
func TestTypedNoticeCensus(t *testing.T) {
	h := typedcensus.Hostile
	exitOne := 1
	cases := []typedcensus.Case{
		typedcensus.C("task completed", typedCompletedNotice(12, "Backend Dev", "success"), typedCompletedNotice(12, h, h)),
		typedcensus.C("task stalled", typedStalledNotice(12, "Fix the build", 9, "Old plan", "success"), typedStalledNotice(12, h, 9, h, h)),
		typedcensus.C("task reminder, waiting", typedTaskReminder(12, "Fix the build", "pending", false), typedTaskReminder(12, h, "pending", false)),
		typedcensus.C("task reminder, waiting behind another", typedTaskReminder(12, "Fix the build", "pending", true), typedTaskReminder(12, h, "pending", true)),
		typedcensus.C("task reminder, in progress", typedTaskReminder(12, "Fix the build", "in_progress", false), typedTaskReminder(12, h, "in_progress", false)),
		typedcensus.C("rejected task, back to its author", typedRejectedNudge(12, "Fix the build", "Security Reviewer"), typedRejectedNudge(12, h, h)),
		typedcensus.C("approved task that continues, back to its author", typedContinuedNudge(12, "Fix the build", "Security Reviewer"), typedContinuedNudge(12, h, h)),
		typedcensus.C("periodic task reminder", typedPeriodicReminder(12, "Fix the build"), typedPeriodicReminder(12, h)),
		typedcensus.C("board reminder", typedBoardReminder("check the queue"), typedBoardReminder(h)),
		typedcensus.C("solo agent reminder", typedSoloReminder("Reminder", 3, "Operator", "check the queue", "the Operator's"), typedSoloReminder("Reminder", 3, h, h, h)),
		typedcensus.C("message wait resolved", typedMessageWaitResolved("Lead Developer", "b-team"), typedMessageWaitResolved(h, h)),
		typedcensus.C("message wait resolved, from another board", typedMessageWaitResolvedFor("Lead Developer", "b-team", 7, true), typedMessageWaitResolvedFor(h, h, 7, true)),
		typedcensus.C("message wait resolved, same board", typedMessageWaitResolvedFor("Lead Developer", "b-team", 7, false), typedMessageWaitResolvedFor(h, h, 7, false)),
		typedcensus.C("task wait resolved", typedTaskWaitResolved(12, "Fix the build", "completed"), typedTaskWaitResolved(12, h, h)),
		typedcensus.C("personal task", claimPrompt(&store.AgentTask{ID: 4, Title: "Fix the build"}), claimPrompt(&store.AgentTask{ID: 4, Title: h})),
		typedcensus.C("task available", taskClaimNudge(12, nil), taskClaimNudge(12, nil)),
		typedcensus.C("task available naming outputs", taskClaimNudge(12, []string{"fix commit", "report"}), taskClaimNudge(12, []string{h, "report"})),
		typedcensus.C("task available, outputs past the cap", taskClaimNudge(12, []string{"a", "b", "c", "d"}), taskClaimNudge(12, []string{h, h, h, h})),
		typedcensus.C("claim waiting at idle naming outputs", claimWaitingText(12, []string{"fix commit"}), claimWaitingText(12, []string{h})),
		typedcensus.C("tasks available", taskNudge, taskNudge),
		typedcensus.C("comment reply reminder", typedReplyNudge(strings.Repeat("a", 64), 28), typedReplyNudge(strings.Repeat("a", 64), 28)),
		typedcensus.C("goal driver", typedGoalDriverNudge(12), typedGoalDriverNudge(12)),
		typedcensus.C("new goal", typedNewGoalNudge(12), typedNewGoalNudge(12)),
		typedcensus.C("artifact reminder", claudeArtifactNudgeText, claudeArtifactNudgeText),
		typedcensus.C("agent UI action", uiActionPrompt(7, "panel-1", 3), uiActionPrompt(7, "panel-1", 3)),
		typedcensus.C("review pool", reviewPoolNudge, reviewPoolNudge),
		typedcensus.C("send now", board.NudgeText(), board.NudgeText()),
		typedcensus.C("no-team approval", typedNoTeamApproved("report.md", strings.Repeat("a", 64), ""), typedNoTeamApproved(h, strings.Repeat("a", 64), "")),
		typedcensus.C("no-team approval with a note", typedNoTeamApproved("report.md", strings.Repeat("a", 64), "Tidy the title."), typedNoTeamApproved(h, strings.Repeat("a", 64), h)),
		typedcensus.C("no-team denial", typedNoTeamDenied("report.md", strings.Repeat("a", 64), "Wrong template."), typedNoTeamDenied(h, strings.Repeat("a", 64), h)),
		typedcensus.C("no-team comment", typedNoTeamComment(strings.Repeat("a", 64), "Please add the Q4 table.", "report.md"), typedNoTeamComment(strings.Repeat("a", 64), h, h)),
		typedcensus.C("no-team review", typedNoTeamReview(strings.Repeat("a", 64), "report.md", 2), typedNoTeamReview(strings.Repeat("a", 64), h, 1)),
		typedcensus.C("single agent answer", typedAgentAskAnswer("Which database?", "Postgres"), typedAgentAskAnswer(h, h)),
		typedcensus.C("board ask answered from Needs you", typedBoardAskAnswer("Which database?", "Postgres"), typedBoardAskAnswer(h, h)),
		typedcensus.C("single agent answer by a server collaborator", typedAgentAskAnswerByCollaborator("Which database?", "Postgres"), typedAgentAskAnswerByCollaborator(h, h)),
		typedcensus.C("board ask answered from Needs you by a server collaborator", typedBoardAskAnswerByCollaborator("Which database?", "Postgres"), typedBoardAskAnswerByCollaborator(h, h)),
		typedcensus.C("single agent dismissed by a server collaborator", typedAgentAskDismissedByCollaborator("Which database?"), typedAgentAskDismissedByCollaborator(h)),
		typedcensus.C("single agent dismissed", typedAgentAskDismissed("Which database?"), typedAgentAskDismissed(h)),
		typedcensus.C("authorization request decided", authNotifyLine(&board.AuthRequest{ID: 7, Action: "upload_attachments", Destination: "https://concur.example.com/x", Items: make([]board.AuthItem, 2)}, "approved"), authNotifyLine(&board.AuthRequest{ID: 7, Action: "upload_attachments", Destination: h, Items: make([]board.AuthItem, 2)}, "approved")),
		typedcensus.C("dialog timeout", dialogTimeoutNotice, dialogTimeoutNotice),
		typedcensus.C("auto recommend", autoRecommendNotice, autoRecommendNotice),
		typedcensus.C("resource place skipped", skippedPlaceText("mac-heavy"), skippedPlaceText(h)),
		typedcensus.C("run finished", finishedRunText("mac-heavy", nil), finishedRunText(h, nil)),
		typedcensus.C("run finished with an exit", finishedRunText("mac-heavy", &exitOne), finishedRunText(h, &exitOne)),
	}
	typedcensus.Run(t, cases)
}

// A completion's typed notice names the task, who completed it and the outcome, and says where the message is: the message itself, which
// the worker wrote, is never typed (goal #7, the Orchestrator's decision).
func TestTheCompletionNoticeCarriesNoMessage(t *testing.T) {
	got := typedCompletedNotice(12, "Backend Dev (approved by Security Reviewer)", "failed")
	assert.Equal(t, "[Task #12 completed by Backend Dev approved by Security Reviewer] Outcome: failed. Run 'coral-board task detail 12' to see the message.", got)
	assert.Equal(t, "reported", typedOutcome("anything else"), "an outcome is one of the fixed words")
	assert.Equal(t, "success", typedOutcome(""))
	assert.Equal(t, "[Wait resolved] Lead Developer posted on b-team. Run 'coral-board read' to see the message.", typedMessageWaitResolved("Lead Developer", "b-team"), "no preview")
	assert.Equal(t, "[Wait resolved] Lead Developer posted on b-team. Run 'coral-board read' to see the message.", typedMessageWaitResolvedFor("Lead Developer", "b-team", 7, false), "a same-board message: the plain notice")
	assert.Equal(t, "[Wait resolved] Lead Developer posted on b-team. Run 'coral-board read' to see the message. Message #7 is from another board; 'coral-board read' shows how to answer it.", typedMessageWaitResolvedFor("Lead Developer", "b-team", 7, true), "from another board: the id and how to answer it")
}

// Every call in this package that types text into an agent's terminal, and where its text comes from (Security on goal #7: the census
// above must not miss a new sender). A new call fails here until its text comes from a census builder and it is listed.
func TestEveryTypedSenderIsInTheCensus(t *testing.T) {
	typedcensus.CheckSites(t, ".", []typedcensus.Site{
		typedcensus.S("agent_exited.go", `board.OneLine(text), "board message"`, 1, "sendAutomated: forwards the text of the callers listed here"),
		typedcensus.S("agent_tasks.go", `prompt, "task notification"`, 1, "claimPrompt (census: personal task)"),
		typedcensus.S("agent_ui.go", `prompt, "agent UI action"`, 1, "uiActionPrompt (census)"),
		typedcensus.S("agent_ui_request.go", `notification, ls.AgentType`, 1, "exception: the person's own request, typed as their own send is (the Orchestrator, goal #7)"),
		typedcensus.S("auto_review.go", `taskClaimNudge(`, 1, "census: task available"),
		typedcensus.S("board_answer_wakes_asker.go", `sendAutomated(ctx, project, sub.SessionName, text)`, 1, "typedBoardAskAnswer (census: board ask answered from Needs you)"),
		typedcensus.S("board_notifications.go", `notification); err`, 2, "typedCompletedNotice (census): to the creator, and to the members task add --notify names (#17739: the fixed notice and the head SHA, never the author's text)"),
		typedcensus.S("board_notifications.go", `typed); err`, 1, "typedStalledNotice (census)"),
		typedcensus.S("board_notifications.go", `sub.SessionName, text); err`, 1, "sendTaskNudge: forwards the text of the callers listed here"),
		typedcensus.S("board_notifications.go", `assignee, text); err`, 1, "typedTaskReminder (census)"),
		typedcensus.S("board_notifications.go", `subscriberID, text); err`, 1, "taskNudge or taskClaimNudge (census)"),
		typedcensus.S("board_notifications.go", `typedPeriodicReminder(`, 1, "census"),
		typedcensus.S("completion_review.go", `typedRejectedNudge(`, 1, "census: rejected task, back to its author (#28780)"),
		typedcensus.S("completion_review.go", `typedContinuedNudge(`, 1, "census: approved task that continues, back to its author (#28796)"),
		typedcensus.S("board_reminders.go", `typedBoardReminder(`, 1, "census"),
		typedcensus.S("board_goals.go", `typedGoalDriverNudge(id)`, 1, "census: goal driver"),
		typedcensus.S("board_goals.go", `typedNewGoalNudge(id)`, 1, "census: new goal"),
		typedcensus.S("artifact_comment_nudge.go", `h.boardHandler.sendAutomated(`, 1, "typedReplyNudge (census: comment reply reminder)"),
		typedcensus.S("board_task_create.go", `taskClaimNudge(`, 1, "census"),
		typedcensus.S("board_goals_backlog.go", `taskClaimNudge(`, 1, "census: task available"),
		typedcensus.S("pool_routing.go", `taskClaimNudge(`, 1, "census: task routed to a free member of its pool (goal #474)"),
		typedcensus.S("board_task_edit.go", `taskClaimNudge(`, 4, "census"),
		typedcensus.S("board_task_flow.go", `taskClaimNudge(`, 1, "census"),
		typedcensus.S("board_waits.go", `sessionName, text); err`, 1, "WakeWaitingAgent: forwards the text of its caller, finishedRunText (census: run finished, #24452)"),
		typedcensus.S("board_waits.go", `skippedPlaceText(resource)); err`, 1, "TellSkippedPlace: skippedPlaceText (census: resource place skipped, #27099)"),
		typedcensus.S("board_waits.go", `nudge); err`, 3, "typedMessageWaitResolved, typedMessageWaitResolvedFor, typedTaskWaitResolved (census)"),
		typedcensus.S("claude_artifact_nudge.go", `text, what)`, 1, "the nudger's deliver: forwards claudeArtifactNudgeText"),
		typedcensus.S("claude_artifact_nudge.go", `claudeArtifactNudgeText`, 1, "census: artifact reminder"),
		typedcensus.S("review_pool.go", `reviewPoolNudge`, 1, "census"),
		typedcensus.S("no_team_notice.go", `board.OneLine(text), "artifact review"`, 1, "tellNoTeamUploader: forwards the text of the builders listed here (census: no-team approval, denial, comment)"),
		typedcensus.S("agent_exited.go", `term.SendInput(ctx, terminalinput.Coral, name, text, agentType, sessionID)`, 1, "deliverAutomated's own send: types the text of its callers, listed here"),
		typedcensus.S("sessions_input.go", `body.Command, body.AgentType`, 1, "exception: POST /send by a caller that is not a person (an agent's tool, a script): the caller's own words, through the gate and its exited-pane guard; who may send is checked before"),
		typedcensus.S("sessions_input.go", `"/keys"`, 1, "exception: POST /keys by a caller that is not a person: the caller's own keys, through the gate"),
		typedcensus.S("hermes_runtime.go", `text, "first message")`, 1, "exception: a Hermes agent's own launch instructions (the board protocol, its role and the launch prompt it was given: the text every other type gets on its command line), written by Coral's launch into a private file and typed once through the gate (#11831)"),
		typedcensus.S("sessions_waiting.go", `ptymanager.DeliverNow(`, 1, "Send now: board.NudgeText (census)"),
		typedcensus.S("sessions_waiting.go", `name, text, ls.AgentType`, 1, "Send now's send: board.NudgeText (census)"),
		typedcensus.S("dialog_timeout.go", `dialogTimeoutNotice, "dialog timeout notice"`, 1, "census: dialog timeout (fixed, no digit)"),
		typedcensus.S("dialog_timeout_opencode.go", `dialogTimeoutNotice, "dialog timeout notice"`, 1, "census: dialog timeout (fixed, no digit)"),
		typedcensus.S("agent_exited.go", `text, what, wanted)`, 1, "deliverAutomatedWhile: forwards the text of its callers, listed here"),
		typedcensus.S("agent_exited.go", `text, what, nil)`, 1, "deliverNoticeRetrying: forwards the text of its callers, listed here"),
		typedcensus.S("reminders.go", `msg, "reminder", nil)`, 1, "typedSoloReminder (census: solo agent reminder)"),
		typedcensus.S("agent_asks.go", `ask.SessionName, agentType, sessionID, text, "operator answer"`, 1, "typedAgentAskAnswer (census: single agent answer)"),
		typedcensus.S("agent_asks.go", `ask.SessionName, agentType, sessionID, text, "operator dismissed"`, 1, "typedAgentAskDismissed (census: single agent dismissed)"),
		typedcensus.S("auth_requests.go", `line, "authorization notice"`, 1, "authNotifyLine (census: authorization request decided, task #30181): fixed words, an integer id, the validated action and an ASCII host"),
		typedcensus.S("auto_recommend.go", `autoRecommendNotice, "recommended-pick notice"`, 1, "census: auto-recommend (fixed, no digit)"),
	})
}
