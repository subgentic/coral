package resourcequeue

import (
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"testing"
)

func TestDrainStopsDirectAndPoolGrantsWhileHoldsFinish(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "pool", Members: []string{"mac"}}))
	assert.True(t, claim(t, q, "mac", "holder", 0).Granted)
	require.NoError(t, q.Define(Resource{Key: "mac", Slots: 1, Drained: true}))
	_, err := q.Renew("mac", "holder")
	require.NoError(t, err)
	assert.False(t, claim(t, q, "pool", "pool-waiter", 0).Granted)
	assert.False(t, claim(t, q, "mac", "direct-waiter", 0).Granted)
	require.NoError(t, q.Release("mac", "holder"))
	st, err := q.Status("mac")
	require.NoError(t, err)
	assert.Empty(t, st.Holders)
	require.NoError(t, q.Define(Resource{Key: "mac", Slots: 1}))
	st, err = q.Status("pool")
	require.NoError(t, err)
	assert.Len(t, st.Holders, 1)
}

func TestDrainedPoolCannotReceiveGrantsThroughMemberRelease(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "pool", Members: []string{"mac"}, Drained: true}))
	assert.False(t, claim(t, q, "pool", "waiting", 0).Granted)
	assert.True(t, claim(t, q, "mac", "direct", 0).Granted)
	require.NoError(t, q.Release("mac", "direct"))
	st, err := q.Status("pool")
	require.NoError(t, err)
	assert.Empty(t, st.Holders)
	require.NoError(t, q.Define(Resource{Key: "pool", Members: []string{"mac"}}))
	st, err = q.Status("pool")
	require.NoError(t, err)
	assert.Len(t, st.Holders, 1)
}

func TestDrainSurvivesReload(t *testing.T) {
	p := &memPersist{}
	q, _ := fixture(t, Config{Persist: p})
	require.NoError(t, q.Define(Resource{Key: "mac", Slots: 1, Drained: true}))
	restored, err := New(Config{Persist: p})
	require.NoError(t, err)
	assert.False(t, claim(t, restored, "mac", "next", 0).Granted)
}
