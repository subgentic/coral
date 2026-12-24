package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29236: the queue's timing is configuration. A queue with none behaves as before; a configured default lease is the lease of a resource that sets none; a resource's own lease wins; the timing can change while
// the queue runs.

func leaseOfHold(t *testing.T, q *Queue, key string) time.Duration {
	t.Helper()
	st, err := q.Status(key)
	require.NoError(t, err)
	require.Len(t, st.Holders, 1)
	return st.Holders[0].Lease.Sub(st.Holders[0].Granted)
}

func TestTheDefaultLeaseIsTheBuiltInOneUntilTheQueueIsConfigured(t *testing.T) {
	q, _ := fixture(t, Config{})
	claim(t, q, "mac", "a", 0)
	assert.Equal(t, DefaultLease, leaseOfHold(t, q, "mac"))
	assert.Equal(t, DefaultLease, q.DefaultLease())
}

func TestAConfiguredDefaultLeaseIsTheLeaseOfAResourceThatSetsNoneAndItsOwnLeaseWins(t *testing.T) {
	q, _ := fixture(t, Config{DefaultLease: 10 * time.Minute})
	require.NoError(t, q.Define(Resource{Key: "own", Slots: 1, MaxLease: 45 * time.Minute}))
	claim(t, q, "mac", "a", 0)
	claim(t, q, "own", "a", 0)
	assert.Equal(t, 10*time.Minute, leaseOfHold(t, q, "mac"), "no lease of its own: the configured default")
	assert.Equal(t, 45*time.Minute, leaseOfHold(t, q, "own"), "its own lease wins")
}

func TestTheTimingChangesWhileTheQueueRunsAndAHoldIsRenewedByTheNewLease(t *testing.T) {
	q, c := fixture(t, Config{})
	claim(t, q, "mac", "a", 0)
	q.SetTiming(Timing{DefaultLease: 5 * time.Minute})
	assert.Equal(t, 5*time.Minute, q.DefaultLease())
	assert.Equal(t, DefaultLease, leaseOfHold(t, q, "mac"), "a hold keeps the lease it was granted")
	c.add(time.Minute)
	e, err := q.Renew("mac", "a")
	require.NoError(t, err)
	assert.Equal(t, 5*time.Minute, e.Lease.Sub(c.now()), "a renewal uses the new default")
}

// holderAfterRelease: a holder and a polling waiter; 45 seconds after the waiter last asked, the holder releases. Who holds the slot then?
func holderAfterRelease(t *testing.T, q *Queue, c *clock) []string {
	t.Helper()
	claim(t, q, "mac", "holder", 0)
	_, err := q.Claim("mac", Claimant{Agent: "waiter", Polls: true})
	require.NoError(t, err)
	id, ok := q.WaitingFor("mac", "waiter")
	require.True(t, ok)
	require.True(t, q.TouchPoll("mac", "waiter", id))
	c.add(45 * time.Second)
	require.NoError(t, q.Release("mac", "holder"))
	st, _ := q.Status("mac")
	return names(st.Holders)
}

func TestAWaitingEntryIsTakenForAbandonedAfterTheConfiguredWaitStale(t *testing.T) {
	q, c := fixture(t, Config{WaitStale: time.Minute})
	assert.Equal(t, []string{"waiter"}, holderAfterRelease(t, q, c), "45 seconds without asking is inside a minute: the slot goes to it")

	q2, c2 := fixture(t, Config{WaitStale: time.Minute})
	q2.SetTiming(Timing{WaitStale: 10 * time.Second}) // changed while it runs
	assert.Empty(t, holderAfterRelease(t, q2, c2), "past the new, shorter time the place is not waited on: the slot is not handed to it")
}

func TestAResourcesIdleGraceIsKeptByARedefineThatLeavesItOutAndRefusedWhenOutOfBounds(t *testing.T) {
	q, _ := fixture(t, Config{})
	require.NoError(t, q.Define(Resource{Key: "mac", Slots: 2, IdleGrace: 30 * time.Second}))
	st, _ := q.Status("mac")
	assert.Equal(t, 30*time.Second, st.Resource.IdleGrace)
	require.NoError(t, q.Define(Resource{Key: "mac", Slots: 3}), "a redefine that names only slots")
	st, _ = q.Status("mac")
	assert.Equal(t, 30*time.Second, st.Resource.IdleGrace, "kept")
	assert.Equal(t, 3, st.Resource.Slots)
	for _, bad := range []time.Duration{time.Second, 25 * time.Hour, -time.Minute} {
		assert.ErrorIs(t, q.Define(Resource{Key: "mac", Slots: 3, IdleGrace: bad}), ErrBadResource, bad.String())
	}
}
