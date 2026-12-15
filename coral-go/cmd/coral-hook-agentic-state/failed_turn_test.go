package main

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26726: a turn that ended on a provider error is posted as a stop with detail.failed and an error class, for Pi (its extension's flag and class) as for Claude (StopFailure).
func TestPiFailedSettleIsAFailedStopWithItsClass(t *testing.T) {
	out, ok := fromPi(map[string]any{"session_id": "s-1", "aborted": false, "failed": true, "error_class": "context", "input_tokens": 5.0}, "Stop")
	require.True(t, ok)
	ev := parseAgenticEvent(out, "Stop", "s-1")
	require.NotNil(t, ev)
	assert.Equal(t, "stop", ev["event_type"])
	assert.Equal(t, "Agent stopped: error", ev["summary"])
	assert.Equal(t, map[string]any{"failed": true, "error_class": "context"}, ev["detail_json"], "the same detail.failed as Claude's StopFailure, and the class")

	out, _ = fromPi(map[string]any{"failed": true, "error_class": "http_502"}, "Stop")
	assert.Equal(t, "http_502", parseAgenticEvent(out, "Stop", "s-1")["detail_json"].(map[string]any)["error_class"])

	for name, bad := range map[string]any{"not a class": "Context size has been exceeded.", "a control character": "rate\n", "html": "<b>x</b>", "a number": 500.0} {
		out, _ = fromPi(map[string]any{"failed": true, "error_class": bad}, "Stop")
		detail := parseAgenticEvent(out, "Stop", "s-1")["detail_json"].(map[string]any)
		assert.Equal(t, true, detail["failed"], name)
		assert.Equal(t, "", detail["error_class"], name+": dropped")
	}

	out, _ = fromPi(map[string]any{"aborted": true, "failed": true, "error_class": "rate"}, "Stop")
	ev = parseAgenticEvent(out, "Stop", "s-1")
	assert.Equal(t, "Agent stopped: aborted", ev["summary"], "an Escape is not a failure")
	assert.Nil(t, ev["detail_json"])

	out, _ = fromPi(map[string]any{"aborted": false}, "Stop")
	ev = parseAgenticEvent(out, "Stop", "s-1")
	assert.Equal(t, "Agent stopped: end_turn", ev["summary"])
	assert.Nil(t, ev["detail_json"], "a run that ended normally")

	// The failure rides the Stop a shutdown carries too.
	out, _ = fromPi(map[string]any{"reason": "quit", "stop": true, "failed": true, "error_class": "overloaded"}, "SessionEnd")
	st, _ := out["_pi_stop"].(map[string]any)
	require.NotNil(t, st)
	assert.Equal(t, map[string]any{"failed": true, "error_class": "overloaded"}, parseAgenticEvent(st, "Stop", "s-1")["detail_json"])
}

// A Claude Stop has no such keys, and a payload that names them is not Pi's translation: the keys fromPi writes start with _pi_.
func TestClaudeStopIsNeverFailedByItsPayload(t *testing.T) {
	ev := parseAgenticEvent(map[string]any{"hook_event_name": "Stop", "failed": true, "error_class": "rate"}, "Stop", "s-1")
	raw, _ := json.Marshal(ev)
	assert.NotContains(t, string(raw), "failed")
}

func TestClaudeStopFailureCarriesItsClass(t *testing.T) {
	for errType, want := range map[string]string{"rate_limit": "rate", "authentication_failed": "auth", "billing_error": "auth", "server_error": "overloaded", "invalid_request": "other", "unknown": "other", "": ""} {
		ev := parseAgenticEvent(map[string]any{"hook_event_name": "StopFailure", "error": errType}, "StopFailure", "s-1")
		require.NotNil(t, ev, errType)
		assert.Equal(t, "stop", ev["event_type"])
		detail := ev["detail_json"].(map[string]any)
		assert.Equal(t, true, detail["failed"], errType)
		assert.Equal(t, want, detail["error_class"], errType)
	}
}
