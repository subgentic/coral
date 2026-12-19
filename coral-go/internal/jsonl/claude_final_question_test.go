package jsonl

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestClaudeFinalQuestionOnlyUsesCompletedMainReplies(t *testing.T) {
	question := "Should I go ahead with this plan?"
	for _, tc := range []struct {
		name, kind, model, stop string
		sidechain, apiError     bool
		content                 any
		want                    string
	}{
		{name: "captured direct plan ask", kind: "assistant", model: "claude-haiku-5-5", stop: "end_turn", content: []map[string]any{{"type": "text", "text": "My plan.\n\n" + question}}, want: question},
		{name: "explicit approval with inline code", kind: "assistant", model: "claude-haiku-5-5", stop: "end_turn", content: []map[string]any{{"type": "text", "text": "Please approve this plan: `plan.md`"}}, want: "Please approve this plan: `plan.md`"},
		{name: "in progress", kind: "assistant", model: "claude-haiku-5-5", content: []map[string]any{{"type": "text", "text": question}}},
		{name: "sidechain", kind: "assistant", model: "claude-haiku-5-5", stop: "end_turn", sidechain: true, content: []map[string]any{{"type": "text", "text": question}}},
		{name: "synthetic", kind: "assistant", model: "<synthetic>", stop: "end_turn", content: question},
		{name: "API error", kind: "assistant", model: "claude-haiku-5-5", stop: "end_turn", apiError: true, content: question},
		{name: "tool call", kind: "assistant", model: "claude-haiku-5-5", stop: "tool_use", content: []map[string]any{{"type": "tool_use", "input": map[string]any{"command": question}}}},
		{name: "tool result quote", kind: "user", content: []map[string]any{{"type": "tool_result", "content": question}}},
		{name: "ordinary trailing offer", kind: "assistant", model: "claude-haiku-5-5", stop: "end_turn", content: []map[string]any{{"type": "text", "text": "Done.\n\nWould you like me to add more tests?"}}},
		{name: "different go-ahead offer", kind: "assistant", model: "claude-haiku-5-5", stop: "end_turn", content: []map[string]any{{"type": "text", "text": "Should I go ahead and add more tests?"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var state claudeTurnCache
			record := map[string]any{"type": tc.kind, "timestamp": "2026-12-19T09:00:00Z", "isSidechain": tc.sidechain, "isApiErrorMessage": tc.apiError, "message": map[string]any{"model": tc.model, "stop_reason": tc.stop, "content": tc.content}}
			line, err := json.Marshal(record)
			require.NoError(t, err)
			updateClaudeTranscriptState(&state, line)
			require.Equal(t, tc.want, state.question)
		})
	}
}

func TestClaudeFinalQuestionClearsAndTracksTurnCompletion(t *testing.T) {
	var state claudeTurnCache
	ask := []byte(`{"type":"assistant","timestamp":"2026-12-19T09:00:00Z","message":{"model":"claude-haiku-5-5","stop_reason":"end_turn","content":[{"type":"text","text":"Should I go ahead with this plan?"}]}}`)
	updateClaudeTranscriptState(&state, ask)
	require.NotEmpty(t, state.question)
	updateClaudeTranscriptState(&state, []byte(`{"type":"system","subtype":"turn_duration","timestamp":"2026-12-19T09:00:01Z"}`))
	require.Equal(t, time.Date(2026, 12, 19, 9, 0, 1, 0, time.UTC), state.questionAt)
	// A background subagent cannot raise or settle the main thread's question.
	updateClaudeTranscriptState(&state, []byte(`{"type":"assistant","isSidechain":true,"timestamp":"2026-12-19T09:00:02Z","message":{"model":"claude-haiku-5-5","stop_reason":"end_turn","content":[{"type":"text","text":"Done"}]}}`))
	require.NotEmpty(t, state.question)
	for _, line := range []string{
		`{"type":"user","timestamp":"2026-12-19T09:01:00Z","message":{"content":"Approved, go ahead."}}`,
		`{"type":"user","timestamp":"2026-12-19T09:01:00Z","message":{"content":"[Request interrupted by user]"}}`,
		`{"type":"assistant","isApiErrorMessage":true,"timestamp":"2026-12-19T09:01:00Z","message":{"model":"claude-haiku-5-5","content":"Failed"}}`,
		`{"type":"assistant","timestamp":"2026-12-19T09:01:00Z","message":{"model":"claude-haiku-5-5","stop_reason":"tool_use","content":[{"type":"tool_use","name":"Bash"}]}}`,
	} {
		updateClaudeTranscriptState(&state, ask)
		updateClaudeTranscriptState(&state, []byte(line))
		require.Empty(t, state.question, line)
		require.True(t, state.questionAt.IsZero(), line)
	}
}

// A transcript can leave stop_reason null/missing until its separate turn end.
// A question-shaped text chunk alone must never turn a working agent into Needs you.
func TestClaudeFinalQuestionWithSeparateTurnEnd(t *testing.T) {
	for _, stop := range []string{`null`, `""`} {
		var state claudeTurnCache
		ask := []byte(`{"type":"assistant","timestamp":"2026-12-19T09:00:00Z","message":{"model":"claude-haiku-5-5","stop_reason":` + stop + `,"content":[{"type":"text","text":"Should I go ahead with this plan?"}]}}`)
		updateClaudeTranscriptState(&state, ask)
		require.Empty(t, state.question, "text alone is not completed")
		require.NotEmpty(t, state.questionCandidate)
		updateClaudeTranscriptState(&state, []byte(`{"type":"system","subtype":"turn_duration","timestamp":"2026-12-19T09:00:01Z"}`))
		require.Equal(t, "Should I go ahead with this plan?", state.question)
		updateClaudeTranscriptState(&state, []byte(`{"type":"user","timestamp":"2026-12-19T09:00:02Z","message":{"content":"Approved"}}`))
		require.Empty(t, state.question)
		require.Empty(t, state.questionCandidate)
	}
}

func TestClaudeFinalQuestionDecodesEscapedKeywords(t *testing.T) {
	var state claudeTurnCache
	updateClaudeTranscriptState(&state, []byte(`{"type":"assistant","timestamp":"2026-12-19T09:00:00Z","message":{"model":"claude-haiku-5-5","stop_reason":"end_turn","content":[{"type":"text","text":"Should I go \u0061head with this plan?"}]}}`))
	require.Equal(t, "Should I go ahead with this plan?", state.question)
}
