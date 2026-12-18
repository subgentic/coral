package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27814: callers that ask often (a sweep, a claim, a wait poll) extended every bound lease each time, one write and fsync each.

func TestRenewIfLowLeavesALeaseWithMoreThanHalfLeft(t *testing.T) {
	p := &countPersist{}
	q, c := fixture(t, Config{Persist: p})
	claim(t, q, "mac", "a", 0)
	st, _ := q.Status("mac")
	lease0, renews0, saves0 := st.Holders[0].Lease, st.Holders[0].Renews, p.saves.Load()

	c.add(DefaultLease / 4)
	e, renewed, err := q.RenewIfLow("mac", "a")
	require.NoError(t, err)
	assert.False(t, renewed)
	assert.Equal(t, lease0, e.Lease, "the lease was not moved")
	assert.Equal(t, renews0, e.Renews)
	assert.Equal(t, saves0, p.saves.Load(), "and nothing was written")
}

func TestRenewIfLowRenewsALeasePastHalf(t *testing.T) {
	p := &countPersist{}
	q, c := fixture(t, Config{Persist: p})
	claim(t, q, "mac", "a", 0)
	st, _ := q.Status("mac")
	renews0, saves0 := st.Holders[0].Renews, p.saves.Load()

	c.add(DefaultLease/2 + time.Minute) // under half left
	e, renewed, err := q.RenewIfLow("mac", "a")
	require.NoError(t, err)
	assert.True(t, renewed)
	assert.Equal(t, renews0+1, e.Renews)
	assert.Equal(t, c.now().Add(DefaultLease), e.Lease, "to a full lease from now")
	assert.Greater(t, p.saves.Load(), saves0, "and written")
}

func TestRenewIfLowNeverLetsALeaseRunOutEarlierThanRenewWould(t *testing.T) {
	q, c := fixture(t, Config{})
	claim(t, q, "mac", "a", 0)
	// stepping by under half a lease: each look either leaves it (more than half left) or renews it; the hold never lapses
	for i := 0; i < 40; i++ {
		c.add(DefaultLease/2 - time.Minute)
		_, _, err := q.RenewIfLow("mac", "a")
		require.NoError(t, err)
		ended, err := q.Reap()
		require.NoError(t, err)
		require.Empty(t, ended, "step %d: the hold is still there", i)
	}
}

func TestRenewIfLowAnswersLikeRenewForAnAgentThatDoesNotHold(t *testing.T) {
	q, _ := fixture(t, Config{})
	claim(t, q, "mac", "a", 0)
	claim(t, q, "mac", "b", 0) // waits
	_, _, err := q.RenewIfLow("mac", "b")
	assert.ErrorIs(t, err, ErrNotHolder)
	_, _, err = q.RenewIfLow("nope", "a")
	assert.ErrorIs(t, err, ErrNoResource)
}
