package hubproxy

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #23706: the machine's connector gives up on a write ("local request took too long" or "failed", an upstream error with no status of the machine's own) AFTER the request reached the machine's Coral. For a write the
// Hub proxy used to say "remote unreachable" and mark the whole machine unreachable, so the dashboard said "This computer is not responding" about a press that may well have landed (an answer to a permission prompt).
// A write now gets the one answer the dashboard already knows for it (502 outcome_unknown, "That may have reached the computer. Check before trying again."), and the machine, which did answer, keeps its status.
// A read has nothing to lose by being tried again and keeps the old outage answer.
func TestAWriteTheMachineCutShortIsOutcomeUnknownAndTheMachineStaysReachable(t *testing.T) {
	rec := &markRecorder{}
	h := New(rec)
	cut := &tunnel.StreamError{Code: tunnel.CodeUpstream, Message: "local request took too long"}
	call := func(method string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.writeUpstreamErrFor(w, httptest.NewRequest(method, "/api/remote/srv-1/api/sessions/live/a/answer-prompt", nil), "srv-1", cut)
		return w
	}

	w := call(http.MethodPost)
	assert.Equal(t, http.StatusBadGateway, w.Code)
	var body map[string]string
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	assert.Equal(t, "outcome_unknown", body["code"])
	assert.Equal(t, "outcome_unknown", body["error"])
	assert.Empty(t, rec.marks, "the machine took the request: it is not marked unreachable")

	w = call(http.MethodGet)
	assert.Equal(t, http.StatusBadGateway, w.Code)
	body = nil
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	assert.Equal(t, "remote unreachable", body["error"], "a read is the old outage answer")
	assert.Equal(t, []string{"srv-1 " + StatusUnreachable}, rec.marks)
}
