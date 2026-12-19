package jsonl

import (
	"encoding/json"
	"github.com/stretchr/testify/require"
	"testing"
	"time"
)

func TestCodexFinalQuestion(t *testing.T) {
	for _, text := range []string{
		"Please approve this plan before I post the assignment.",
		"Should I go ahead with this plan?",
		"Proposed delegation:\n1. Assign Lead.\n\nPlease approve this plan before I post the assignment.",
		"I’m still waiting for your approval of the proposed assignment before delegating implementation.",
		"Please approve this plan: `plan.md`",
		"Please decide whether we should release before I proceed.",
	} {
		t.Run(text, func(t *testing.T) { require.NotEmpty(t, codexFinalQuestion(text), text) })
	}
	for _, text := range []string{
		"Done. The implementation and tests pass.",
		"Would you like me to deploy this?",
		"Could you confirm that looks right?",
		"Please confirm if you need anything else.",
		"The user asked: Please approve this plan.",
		"> Please approve this plan.",
		"```\nPlease approve this plan.\n```",
		"Please approve this plan.\n\nActually, I completed it already.",
		"A tool printed: needs your approval",
		"Please approve this planetary simulation output.",
		"Please decide whether you want anything else.",
	} {
		t.Run(text, func(t *testing.T) { require.Empty(t, codexFinalQuestion(text), text) })
	}
}

func TestCodexFinalQuestionLifecycle(t *testing.T) {
	var state codexTurnCache
	var tick int
	add := func(payload map[string]any) {
		tick++
		line, err := json.Marshal(map[string]any{"timestamp": time.Unix(int64(tick), 0).UTC().Format(time.RFC3339Nano), "type": "event_msg", "payload": payload})
		require.NoError(t, err)
		updateCodexTurnState(&state, line)
	}
	ask := "Please approve this plan before I proceed."
	add(map[string]any{"type": "task_started"})
	add(map[string]any{"type": "agent_message", "message": ask})
	require.Empty(t, state.question, "a commentary message is not a completed question")
	add(map[string]any{"type": "task_complete"})
	require.Equal(t, ask, state.question)
	add(map[string]any{"type": "user_message"})
	require.Empty(t, state.question, "the person's reply clears the question")
	require.True(t, state.active)
	add(map[string]any{"type": "task_complete", "last_agent_message": "Done."})
	require.Empty(t, state.question)
	add(map[string]any{"type": "task_started"})
	add(map[string]any{"type": "agent_message", "message": ask})
	add(map[string]any{"type": "turn_aborted"})
	require.Empty(t, state.question)
	add(map[string]any{"type": "task_started"})
	add(map[string]any{"type": "agent_message", "message": ask})
	add(map[string]any{"type": "error", "message": "provider failed"})
	add(map[string]any{"type": "task_complete", "last_agent_message": ask})
	require.Empty(t, state.question, "an error is not a request")
}

// Representative endings, written for #28011; these are NOT captured transcripts.
// Corpus requirement amended by Orchestrator on the task, 2026-12-19 07:34Z.
func TestCodexRepresentativeTrailingOffersStayIdle(t *testing.T) {
	for _, text := range []string{
		"Would you like me to add tests?",
		"Would you like me to deploy this?",
		"Would you like me to explain the implementation?",
		"Would you like me to open a pull request?",
		"Would you like me to check another browser?",
		"Could you confirm that looks right?",
		"Could you confirm the result on your machine?",
		"Could you confirm if anything else is needed?",
		"Please confirm if you need anything else.",
		"Please confirm that the output looks correct.",
		"Please choose whichever approach you prefer.",
		"Which option would you like me to explain?",
		"Let me know if you want any changes.",
	} {
		t.Run(text, func(t *testing.T) { require.Empty(t, codexFinalQuestion("Done. All checks pass.\n\n"+text)) })
	}
}
