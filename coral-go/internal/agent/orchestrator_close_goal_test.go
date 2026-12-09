package agent

import (
	"strings"
	"testing"
)

// Walk fix 3 (#22823): the Orchestrator closes a goal itself once the person approved the file the goal waited on and every task is done, and leaves it active while a task is open. This pins the WORDING of the prompt, not what an Orchestrator does with it.
func TestOrchestratorPromptSaysToCloseTheGoalWhenApprovedAndAllTasksDone(t *testing.T) {
	p := DefaultOrchestratorActionPrompt
	for _, want := range []string{
		"approved the file the goal was waiting on and every task of the goal is done",
		"complete your own planning task, then run coral-board goal close <id>",
		"Done: you approved review.md v2; 4 tasks done",
		"--result <the approved file's coral://artifacts link>",
		"If any task is still open, leave the goal active",
	} {
		if !strings.Contains(p, want) {
			t.Errorf("the Orchestrator's prompt should say %q", want)
		}
	}
	// A single-use sign-in link must never be printed in an agent's terminal and sent on (#21549): the prompt names no coral open at all.
	if strings.Contains(p, "--no-result") {
		t.Error("the close names the approved file with --result, not --no-result (#21811)")
	}
	if strings.Contains(p, "coral open") {
		t.Error("the Orchestrator's prompt must not tell it to run coral open or send a sign-in link")
	}
}

// Task #25438: the team leader's finish line shows the full goal close form; the old one left out --no-result, and closes failed.
func TestLeaderFinishLineShowsTheFullGoalCloseForm(t *testing.T) {
	for _, want := range []string{
		`coral-board goal close <id> --reason "Done: <what was delivered>" --result <file or coral://artifacts link>`,
		`or --no-result "why" when the goal has no file`,
		"a git ref like main@sha is not a result",
	} {
		if !strings.Contains(leaderFinishLine, want) {
			t.Errorf("the leader's finish line should say %q", want)
		}
	}
}
