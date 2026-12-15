package routes

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

// Task #26726: Codex says a turn failed only in its rollout; the stop that ended that turn (the rollout's, or the Stop hook's for the same turn) is marked failed, and a newer turn is left alone.
func TestMarkTurnFailedMarksOnlyTheStopOfThatTurn(t *testing.T) {
	errAt := time.Date(2026, 12, 15, 1, 31, 0, 0, time.UTC)
	in := SessionStateInput{Events: []StateEvent{{Type: "prompt_submit", At: errAt.Add(-time.Minute)}, {Type: "stop", At: errAt}}}
	markTurnFailed(&in, errAt, "context")
	assert.True(t, in.Events[1].Failed)
	assert.Equal(t, "context", in.Events[1].ErrorClass)
	s := DeriveSessionState(in)
	assert.True(t, s.LastTurnFailed)
	assert.Equal(t, "context", s.LastErrorClass)

	hookStop := SessionStateInput{Events: []StateEvent{{Type: "stop", At: errAt.Add(-time.Second)}}} // the hook's second precision
	markTurnFailed(&hookStop, errAt, "rate")
	assert.True(t, hookStop.Events[0].Failed, "the Stop hook of the same turn")

	older := SessionStateInput{Events: []StateEvent{{Type: "stop", At: errAt.Add(-time.Minute)}}}
	markTurnFailed(&older, errAt, "rate")
	assert.False(t, older.Events[0].Failed, "an older turn's stop")

	newer := SessionStateInput{Events: []StateEvent{{Type: "stop", At: errAt}, {Type: "prompt_submit", At: errAt.Add(time.Minute)}}}
	markTurnFailed(&newer, errAt, "rate")
	assert.False(t, newer.Events[0].Failed)
	assert.False(t, DeriveSessionState(newer).LastTurnFailed, "a newer turn is going on")

	bad := SessionStateInput{Events: []StateEvent{{Type: "stop", At: errAt}}}
	markTurnFailed(&bad, errAt, "Context size has been exceeded.")
	assert.True(t, bad.Events[0].Failed)
	assert.Equal(t, "", bad.Events[0].ErrorClass, "only a class")
}
