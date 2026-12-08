package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// #25116: a person's message to an agent that is still starting is held and typed once its input box is up, not made to wait ten seconds and then refused. Never ready: the sender is told, in order.

type startingRig struct {
	h    *SessionsHandler
	term *agentTerm
	send func(text string) *httptest.ResponseRecorder
	name string
	sid  string
}

func newStartingRig(t *testing.T) *startingRig {
	t.Helper()
	_, h, mock, ss := setupSessionsTestServer(t)
	sid := "eeeeeeee-2511-4000-8000-000000000116"
	name := naming.SessionName("codex", sid)
	mock.addSession(name, "/tmp/project")
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "codex", AgentName: "chat", WorkingDir: "/tmp/project"}))
	term := &agentTerm{mockSessionTerminal: mock}
	term.show("") // starting: no box yet, no event
	h.terminal = term
	h.sendGate.set(func(tm *humanSendTimings) {
		tm.ReadyWait, tm.PollEvery, tm.EnterWait, tm.ConfirmWait, tm.SlowCommandWait = 400*time.Millisecond, 5*time.Millisecond, 30*time.Millisecond, 80*time.Millisecond, 400*time.Millisecond
	})
	oldS, oldP, oldM := personHoldSettle.Load(), personHoldPoll.Load(), personStartMax.Load()
	personHoldSettle.Store(20 * time.Millisecond)
	personHoldPoll.Store(5 * time.Millisecond)
	t.Cleanup(func() { // last: a hold reads these when it starts, so they are put back only after it has ended
		personHoldSettle.Store(oldS)
		personHoldPoll.Store(oldP)
		personStartMax.Store(oldM)
	})
	t.Cleanup(func() {
		require.Eventually(t, func() bool { return !h.holds.waiting(personKey(name, sid)) }, 5*time.Second, 5*time.Millisecond)
	})
	r := chi.NewRouter()
	r.Post("/api/sessions/live/{name}/send", h.Send)
	return &startingRig{h: h, term: term, name: name, sid: sid, send: func(text string) *httptest.ResponseRecorder {
		b, _ := json.Marshal(map[string]any{"command": text, "agent_type": "codex", "session_id": sid})
		req := httptest.NewRequest(http.MethodPost, "/api/sessions/live/"+name+"/send", bytes.NewReader(b))
		req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}}
}

func TestAMessageToAStartingAgentIsHeldAtOnceAndTypedOnceItsBoxIsUp(t *testing.T) {
	r := newStartingRig(t)
	personStartMax.Store(time.Minute)
	r.term.onType = func(string) { // the agent takes the message, then finishes its turn
		for _, typ := range []string{"prompt_submit", "stop"} {
			_, _ = r.h.ts.InsertAgentEvent(context.Background(), &store.AgentEvent{AgentName: r.name, SessionID: &r.sid, EventType: typ, Summary: typ})
		}
	}

	first := r.send("first")
	assert.Equal(t, http.StatusAccepted, first.Code, first.Body.String())
	var out map[string]any
	require.NoError(t, json.Unmarshal(first.Body.Bytes(), &out))
	assert.Equal(t, true, out["held"])
	assert.Equal(t, heldStartingNote, out["note"], "said as 'still starting', not as a question waiting")
	second := r.send("second")
	assert.Equal(t, http.StatusAccepted, second.Code, "a second message queues behind the first")
	typed, _ := r.term.counts()
	assert.Empty(t, typed, "nothing is typed into a screen with no box")

	r.term.show(codexReady(t, "")) // the agent's input box is up
	require.Eventually(t, func() bool { typed, _ := r.term.counts(); return len(typed) == 2 }, 20*time.Second, 5*time.Millisecond)
	typed, _ = r.term.counts()
	assert.Equal(t, []string{"first", "second"}, typed, "one copy each, in the order sent")
}

func TestAMessageHeldForAStartingAgentThatNeverStartsTellsTheSender(t *testing.T) {
	r := newStartingRig(t)
	personStartMax.Store(60 * time.Millisecond)
	res := make(chan error, 1)
	heldID, err := r.h.deliverPersonSend(context.Background(), r.name, "codex", r.sid, "too early", false, func(err error) { res <- err })
	require.NoError(t, err)
	require.NotEmpty(t, heldID)
	select {
	case err := <-res:
		assert.Equal(t, errSendNotReady, err)
	case <-time.After(20 * time.Second):
		t.Fatal("the sender was never told")
	}
	typed, _ := r.term.counts()
	assert.Empty(t, typed)
}
