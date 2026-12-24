package server

import (
	"context"
	"errors"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/sessionstate"
	"github.com/subgentic/coral/internal/store"
)

// Audit 6.4: the housekeeping and the Live agent state are wired, and each does its part.

func TestRunEveryRunsAtOnceThenEachIntervalUntilStopped(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	var n atomic.Int32
	done := make(chan struct{})
	go func() { runEvery(ctx, 5*time.Millisecond, func(context.Context) { n.Add(1) }); close(done) }()
	require.Eventually(t, func() bool { return n.Load() >= 3 }, 5*time.Second, 5*time.Millisecond, "once at start, then each tick")
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("runEvery did not stop")
	}
}

func TestTheRouterStartsTheHousekeepingAndGivesLiveTheAgentState(t *testing.T) {
	b, err := os.ReadFile("router_board.go")
	require.NoError(t, err)
	src := string(b)
	assert.Contains(t, src, "deviceHousekeeping(sessStore)", "the daily pass is started")
	assert.Contains(t, src, "liveHandler.SetAgentState(s.liveAgentStateOf())", "Coral Live is given the agents' state")
}

func TestLiveAgentStateReadsSleepArchiveAndTheHookEvents(t *testing.T) {
	at := time.Now()
	prompt := sessionstate.Event{Type: "prompt_submit", Summary: "User submitted prompt", At: at.Add(-time.Second)}
	req := sessionstate.Event{Type: "permission_request", Summary: "Waiting for the user: permission (Bash)", Kind: "permission", ToolName: "Bash", At: at}
	rows := map[string]store.LiveSessionState{"s-sleep": {Sleeping: true}, "s-arch": {Archived: true}, "s-work": {}, "s-wait": {}, "s-quiet": {}}
	evs := map[string][]sessionstate.Event{"s-sleep": {prompt}, "s-arch": {prompt}, "s-work": {prompt}, "s-wait": {prompt, req}}
	a := agentStateReader{
		sessionOf: func(_ context.Context, id string) (string, bool) {
			if id == "nobody" {
				return "", false
			}
			return "s-" + id, true
		},
		row: func(_ context.Context, sid string) (store.LiveSessionState, bool, error) {
			if sid == "s-broken" {
				return store.LiveSessionState{}, false, errors.New("boom")
			}
			r, ok := rows[sid]
			return r, ok, nil
		},
		events: func(_ context.Context, sid string) []sessionstate.Event { return evs[sid] },
	}
	assert.True(t, a.state("sleep").Sleeping)
	assert.False(t, a.state("sleep").Working, "a sleeper is not shown as working whatever its last events were")
	assert.True(t, a.state("arch").Archived)
	assert.True(t, a.state("work").Working)
	st := a.state("wait")
	assert.True(t, st.Waiting)
	assert.False(t, st.Working)
	assert.Zero(t, a.state("quiet"), "no events: idle")
	assert.Zero(t, a.state("nobody"), "no session: idle")
	assert.Zero(t, a.state("broken").Sleeping, "a failed read is idle, not an error")
}
