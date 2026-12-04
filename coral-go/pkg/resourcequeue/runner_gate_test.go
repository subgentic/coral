package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24196, Security's MUST 1: the shell hook sends a run only to a box the Operator marked runner=yes (a box here is always the machine itself); the agent's own claim is its own choice.
func TestAHookClaimNeverLandsOnARemoteBoxWithoutRunnerYes(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now})
	require.NoError(t, err)
	for _, r := range []Resource{
		{Key: "mac", Slots: 1, Where: WhereHere, Facts: map[string]string{"os": "darwin"}},
		{Key: "epoch", Slots: 2, Where: WhereRemote, Facts: map[string]string{"os": "linux"}},
		{Key: "mini", Slots: 2, Where: WhereRemote, Facts: map[string]string{"os": "darwin", RunnerFact: "no"}},
		{Key: "undefined", Slots: 2, Facts: map[string]string{"os": "linux"}},
	} {
		require.NoError(t, q.Define(r))
	}
	require.NoError(t, q.Define(Resource{Key: "pool", Members: []string{"epoch", "mini", "undefined", "mac"}}))

	r, err := q.Claim("pool", Claimant{Agent: "a", Via: "hook"})
	require.NoError(t, err)
	require.True(t, r.Granted)
	assert.Equal(t, "mac", r.Entry.Member, "only the box here is allowed: epoch has no runner fact, mini says no, the undefined one does not say where it is")
	r, err = q.Claim("pool", Claimant{Agent: "b", Via: "hook"})
	require.NoError(t, err)
	assert.False(t, r.Granted, "the Mac is full and no other box is allowed: b waits, it is not sent anywhere")

	require.NoError(t, q.Define(Resource{Key: "epoch", Slots: 2, Where: WhereRemote, Facts: map[string]string{"os": "linux", RunnerFact: "yes"}}))
	_, _ = q.Reap()
	st, err := q.Status("pool")
	require.NoError(t, err)
	var members []string
	for _, e := range st.Holders {
		members = append(members, e.Member)
	}
	assert.Contains(t, members, "epoch", "once the Operator sets runner=yes the waiting hook claim is given epoch: %v", members)

	r, err = q.Claim("pool", Claimant{Agent: "own"})
	require.NoError(t, err)
	assert.True(t, r.Granted, "an explicit claim is the agent's own choice and is not filtered by the fact")
}
