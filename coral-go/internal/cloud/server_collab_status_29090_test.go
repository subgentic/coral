package cloud

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29090 (coral-hub's #29089): the status says whether the live tunnel connection received server_collab/1. True or false only for a connection that is up; absent, never false, when
// there is none or it has ended.

type fakeLink struct {
	done   chan struct{}
	collab bool
}

func (f fakeLink) Done() <-chan struct{} { return f.done }
func (f fakeLink) ServerCollab() bool    { return f.collab }

func TestPeerServerCollabIsKnownOnlyForAnOpenConnectedLink(t *testing.T) {
	open := func(collab bool) fakeLink { return fakeLink{done: make(chan struct{}), collab: collab} }
	ended := open(true)
	close(ended.done)

	got := peerServerCollab(StateConnected, open(true))
	require.NotNil(t, got)
	assert.True(t, *got)
	got = peerServerCollab(StateConnected, open(false))
	require.NotNil(t, got, "connected without the capability is a no, not unknown")
	assert.False(t, *got)

	assert.Nil(t, peerServerCollab(StateConnected, nil), "no connection")
	assert.Nil(t, peerServerCollab(StateConnected, ended), "a connection that has ended, before the state caught up")
	for _, state := range []string{StateOff, StateIdle, StateConnecting, StateRetrying, StateRevoked} {
		assert.Nil(t, peerServerCollab(state, open(true)), state)
	}
}

// The JSON has the field only when it is known, and nothing else rides with it.
func TestServerCollabInTheStatusJSON(t *testing.T) {
	yes, no := true, false
	for want, st := range map[string]Status{
		`"server_collab":true`:  {State: StateConnected, ServerCollab: &yes},
		`"server_collab":false`: {State: StateConnected, ServerCollab: &no},
	} {
		b, err := json.Marshal(st)
		require.NoError(t, err)
		assert.Contains(t, string(b), want)
	}
	b, err := json.Marshal(Status{State: StateRetrying})
	require.NoError(t, err)
	assert.NotContains(t, string(b), "server_collab", "unknown is absent, not false")
}

func statusCollab(m *Manager) (string, *bool) { st := m.Status(); return st.State, st.ServerCollab }

func connectedTo(t *testing.T, collab bool) (*env, *Manager) {
	t.Helper()
	e := newEnv(t)
	e.hub.collab.Store(collab)
	m := e.manager(e.hub.srv.URL)
	start(t, m)
	assert.Nil(t, m.Status().ServerCollab, "before any connection")
	require.NoError(t, m.Connect(context.Background()))
	waitState(t, m, StateConnected)
	e.hub.session(t)
	return e, m
}

func TestTheStatusSaysTheHubAdvertisedServerCollab(t *testing.T) {
	_, m := connectedTo(t, true)
	require.Eventually(t, func() bool { _, v := statusCollab(m); return v != nil }, 5*time.Second, 10*time.Millisecond)
	_, v := statusCollab(m)
	assert.True(t, *v)

	// Disconnected: unknown again, not false.
	require.NoError(t, m.Disconnect(context.Background()))
	require.Eventually(t, func() bool { state, _ := statusCollab(m); return state != StateConnected }, 5*time.Second, 10*time.Millisecond)
	_, v = statusCollab(m)
	assert.Nil(t, v)
}

func TestTheStatusSaysNoForAHubThatDidNotAdvertiseServerCollab(t *testing.T) {
	_, m := connectedTo(t, false)
	require.Eventually(t, func() bool { _, v := statusCollab(m); return v != nil }, 5*time.Second, 10*time.Millisecond)
	_, v := statusCollab(m)
	assert.False(t, *v)
}

// The Hub's end of the connection goes away: from then on the status never says yes or no for it, whatever the state is on the way to retrying.
func TestAConnectionThatEndedIsNeverReportedOn(t *testing.T) {
	e := newEnv(t)
	e.hub.collab.Store(true)
	m := e.manager(e.hub.srv.URL)
	start(t, m)
	require.NoError(t, m.Connect(context.Background()))
	waitState(t, m, StateConnected)
	hubEnd := e.hub.session(t)
	require.Eventually(t, func() bool { _, v := statusCollab(m); return v != nil }, 5*time.Second, 10*time.Millisecond)
	cs := m.session.Load()
	require.NotNil(t, cs)
	e.hub.revoked.Store(true) // no new connection takes its place
	require.NoError(t, hubEnd.Close())
	select {
	case <-cs.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("the connection did not end")
	}
	assert.Nil(t, peerServerCollab(StateConnected, cs), "the ended connection, even while the state still says connected")
	require.Eventually(t, func() bool { state, _ := statusCollab(m); return state != StateConnected }, 10*time.Second, 10*time.Millisecond)
	_, v := statusCollab(m)
	assert.Nil(t, v)
}
