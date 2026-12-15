package sessionstate

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

// Task #26726: a turn that ended on a provider error is recorded as failed, with a class, and stays so until the next turn (the Windows team's #688: four Pi agents sat "idle, waiting for you" 8-20 min
// after a local llama-server's shared context filled).
func TestClassifyErrorReadsAClassNeverTheText(t *testing.T) {
	for text, want := range map[string]string{
		"Context size has been exceeded.":                    ErrorContext, // llama-server's shared-pool text (the #688 failures)
		"the request exceeds the available context size":     ErrorContext,
		"prompt is too long: 210000 tokens > 200000 maximum": ErrorContext,
		"context_length_exceeded":                            ErrorContext,
		"413 Request Entity Too Large":                       ErrorContext,
		"rate_limit":                                         ErrorRate, // Claude's StopFailure error types
		"authentication_failed":                              ErrorAuth,
		"billing_error":                                      ErrorAuth,
		"server_error":                                       ErrorOverloaded,
		"overloaded_error":                                   ErrorOverloaded,
		"429 Too Many Requests":                              ErrorRate,
		"You've hit your usage limit.":                       ErrorRate,
		"401 Unauthorized":                                   ErrorAuth,
		"Invalid API key":                                    ErrorAuth,
		"503 Service Unavailable":                            ErrorOverloaded,
		"connect ECONNREFUSED 127.0.0.1:8080":                ErrorOverloaded,
		"stream disconnected before completion: HTTP 500 from upstream": ErrorOverloaded, // "upstream" names the class before the status
		"HTTP 500":                      "http_500",
		"error 404 not found":           "http_404",
		"the model returned nothing":    ErrorOther,
		"took 4096 ms, version 1.500.2": ErrorOther, // a number that is not a status
		"":                              "",
		"   ":                           "",
	} {
		assert.Equal(t, want, ClassifyError(text), text)
	}
}

func TestNormalizeErrorClassKeepsOnlyTheClasses(t *testing.T) {
	for _, c := range []string{"context", "overloaded", "rate", "auth", "other", "http_400", "http_599"} {
		assert.Equal(t, c, NormalizeErrorClass(c))
	}
	for _, c := range []string{"", "Context", "http_200", "http_600", "http_5000", "context size has been exceeded", "rate\n", "http_50x"} {
		assert.Equal(t, "", NormalizeErrorClass(c), c)
	}
}

func TestNewEventReadsAFailedStop(t *testing.T) {
	d := `{"failed":true,"error":"overloaded_error","error_class":"overloaded"}`
	e := NewEvent("stop", "Agent stopped: error", &d)
	assert.True(t, e.Failed)
	assert.Equal(t, "overloaded", e.ErrorClass)
	bad := `{"failed":true,"error_class":"<b>x</b>"}`
	e = NewEvent("stop", "", &bad)
	assert.True(t, e.Failed, "an unknown class still fails the turn")
	assert.Equal(t, "", e.ErrorClass, "but the class is dropped")
	ok := `{"claude_artifact_ids":["a"]}`
	assert.False(t, NewEvent("stop", "", &ok).Failed, "a stop that ended normally")
	notStop := `{"failed":true,"error_class":"rate"}`
	assert.False(t, NewEvent("tool_use", "", &notStop).Failed, "only a stop can fail a turn")
}

func TestDeriveCarriesAFailedTurnUntilTheNextTurn(t *testing.T) {
	t0 := time.Date(2026, 12, 15, 1, 31, 0, 0, time.UTC)
	prompt := Event{Type: "prompt_submit", At: t0}
	failed := Event{Type: "stop", At: t0.Add(6 * time.Second), Failed: true, ErrorClass: "context"}

	s := Derive(Input{Events: []Event{prompt, failed}})
	assert.True(t, s.AwaitingUser, "it is still idle: the person's move")
	assert.True(t, s.LastTurnFailed)
	assert.Equal(t, "context", s.LastErrorClass)

	for _, next := range []Event{{Type: "prompt_submit"}, {Type: "turn_activity"}, {Type: "tool_use", ToolName: "Bash"}, {Type: "session_reset"}, {Type: "compact_start"}, {Type: "stop"}} {
		next.At = t0.Add(time.Minute)
		s = Derive(Input{Events: []Event{prompt, failed, next}})
		assert.False(t, s.LastTurnFailed, next.Type+" ends the failed turn")
		assert.Equal(t, "", s.LastErrorClass, next.Type)
	}

	s = Derive(Input{Events: []Event{prompt, {Type: "stop", At: t0.Add(time.Second)}}})
	assert.False(t, s.LastTurnFailed, "a turn that ended normally")
	s = Derive(Input{Events: []Event{prompt, {Type: "stop", At: t0.Add(time.Second), Failed: true, ErrorClass: "bogus"}}})
	assert.True(t, s.LastTurnFailed)
	assert.Equal(t, "", s.LastErrorClass, "an unknown class is not carried")
}
