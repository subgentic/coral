package routes

import (
	"context"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25028: with Coral's Auto-accept on, a permission prompt Coral accepts itself must not raise a popup. The live row holds it for the same grace as Claude's auto mode; one still open after it shows, and so
// does a question at once.
func TestTheLiveRowHoldsAPermissionRequestWhileAutoAcceptMayAnswerIt(t *testing.T) {
	prev := autoModeGraceMs.Load()
	t.Cleanup(func() { autoModeGraceMs.Store(prev) })
	row := func(r *holdRig) map[string]any {
		t.Helper()
		rows, err := r.h.liveSessionRows(httptest.NewRequest("GET", "/api/sessions/live", nil), newPhaseTrace("test"), false)
		require.NoError(t, err)
		for _, x := range rows {
			if x["session_id"] == r.sid {
				return x
			}
		}
		t.Fatal("the agent is not in the live rows")
		return nil
	}
	rig := func(until int64) *holdRig {
		r := newHoldRig(t, true)
		ok, err := r.h.ss.EnableAutoAccept(context.Background(), r.sid, "dashboard", until)
		require.NoError(t, err)
		require.True(t, ok)
		r.post(`{"event_type":"prompt_submit","summary":"User submitted prompt","permission_mode":"default"}`)
		return r
	}

	autoModeGraceMs.Store(int64(time.Hour / time.Millisecond))
	r := rig(0)
	r.requestFor("Wants to run: go test ./...")
	assert.True(t, r.h.deriveSingleSessionState(context.Background(), r.sid, 0).NeedsInput, "the events still say the agent waits: auto-accept sees it at once")
	assert.Equal(t, false, row(r)["waiting_for_input"], "Coral may still accept it: the row says nothing waits")

	expired := rig(time.Now().Add(-time.Minute).Unix())
	expired.requestFor("Wants to run: ls")
	assert.Equal(t, true, row(expired)["waiting_for_input"], "auto-accept's time ran out: shown at once")

	q := rig(0)
	q.post(`{"event_type":"permission_request","summary":"Waiting for the user: question","tool_name":"AskUserQuestion","detail_json":{"kind":"question","tool_name":"AskUserQuestion","wants":"Which one?"}}`)
	assert.Equal(t, true, row(q)["waiting_for_input"], "a question is for the person: shown at once")

	autoModeGraceMs.Store(1)
	stuck := rig(0)
	stuck.requestFor("Wants to run: rm -rf /")
	require.Eventually(t, func() bool { return row(stuck)["waiting_for_input"] == true }, 5*time.Second, 5*time.Millisecond, "still open after the grace: the agent is stuck, the Operator's")
}
