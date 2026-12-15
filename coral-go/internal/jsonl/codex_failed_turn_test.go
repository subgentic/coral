package jsonl

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26726: Codex writes an error event_msg when a turn ends on an error, and may write no task_complete and fire no Stop after it. The error is the turn's end, failed, with its class (never its text);
// a stream_error is Codex reconnecting while the turn goes on; the next turn clears it.
func TestCodexErrorRecordEndsTheTurnFailed(t *testing.T) {
	p := filepath.Join(t.TempDir(), "rollout.jsonl")
	write := func(lines ...string) {
		f, err := os.OpenFile(p, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		require.NoError(t, err)
		for _, l := range lines {
			_, err = f.WriteString(l + "\n")
			require.NoError(t, err)
		}
		require.NoError(t, f.Close())
	}
	var state codexTurnCache
	write(`{"timestamp":"2026-12-15T01:30:00.000Z","type":"event_msg","payload":{"type":"task_started"}}`,
		`{"timestamp":"2026-12-15T01:30:02.000Z","type":"event_msg","payload":{"type":"stream_error","message":"Reconnecting... 1/5"}}`)
	kind, _ := readCodexTurnEventIncremental(p, &state)
	assert.Equal(t, "prompt_submit", kind, "a stream_error is a retry, not the turn's end")
	assert.False(t, state.failed)

	write(`{"timestamp":"2026-12-15T01:31:00.000Z","type":"event_msg","payload":{"type":"error","message":"Context size has been exceeded."}}`)
	kind, at := readCodexTurnEventIncremental(p, &state)
	assert.Equal(t, "stop", kind, "the error ends the turn")
	assert.Equal(t, "2026-12-15T01:31:00Z", at.Format(time.RFC3339))
	assert.True(t, state.failed)
	assert.Equal(t, "context", state.errorClass)
	assert.False(t, state.active)

	write(`{"timestamp":"2026-12-15T01:31:01.000Z","type":"event_msg","payload":{"type":"task_complete"}}`)
	kind, _ = readCodexTurnEventIncremental(p, &state)
	assert.Equal(t, "stop", kind)
	assert.True(t, state.failed, "a task_complete after the error in the same turn: still failed")

	write(`{"timestamp":"2026-12-15T01:40:00.000Z","type":"event_msg","payload":{"type":"user_message"}}`)
	kind, _ = readCodexTurnEventIncremental(p, &state)
	assert.Equal(t, "prompt_submit", kind)
	assert.False(t, state.failed, "the next turn clears it")
	assert.Equal(t, "", state.errorClass)

	write(`{"timestamp":"2026-12-15T01:41:00.000Z","type":"event_msg","payload":{"type":"error"}}`)
	readCodexTurnEventIncremental(p, &state)
	assert.True(t, state.failed)
	assert.Equal(t, "other", state.errorClass, "an error with no text is still a class")

	r := NewSessionReader()
	r.getOrCreateSessionCache("s-1").codexState = state
	failed, class := r.CodexTurnFailed("s-1")
	assert.True(t, failed)
	assert.Equal(t, "other", class)
}
