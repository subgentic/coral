package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28473: one agent's runs piggybacked on one hold and renewed its lease for 2h22m while the next in line waited. Past the fairness caps, and only while an agent waits, a new run is refused a share and the lease
// is no longer extended.
func TestALongHoldDoesNotTakeNewRunsOrRenewsWhileAnotherWaits(t *testing.T) {
	q, c := fixture(t, Config{})
	r, err := q.Claim("mac", Claimant{Agent: "a", RunID: "r1", RunPID: 4242})
	require.NoError(t, err)
	require.True(t, r.Granted)

	// nobody waits: a new run joins however long the hold has stood, and a renewal extends it
	c.add(PiggybackCap + time.Minute)
	_, err = q.Claim("mac", Claimant{Agent: "a", RunID: "r2", RunPID: 4243})
	require.NoError(t, err, "no one waits, so a second run may share the hold")
	c.add(HoldCap)
	_, err = q.Renew("mac", "a")
	require.NoError(t, err, "no one waits, so the lease is renewed past the cap")

	// someone waits: over the piggyback cap a new run is refused, one already on the entry keeps asking
	q2, c2 := fixture(t, Config{})
	_, err = q2.Claim("mac", Claimant{Agent: "a", RunID: "r1", RunPID: 4242})
	require.NoError(t, err)
	assert.False(t, claim(t, q2, "mac", "b", 0).Granted)
	c2.add(PiggybackCap - time.Minute)
	_, err = q2.Claim("mac", Claimant{Agent: "a", RunID: "r2", RunPID: 4243})
	require.NoError(t, err, "under the cap a second run still joins")
	c2.add(2 * time.Minute)
	_, err = q2.Claim("mac", Claimant{Agent: "a", RunID: "r3", RunPID: 4244})
	assert.ErrorIs(t, err, ErrHoldTooLong, "over the cap a new run does not extend the hold past the waiting agent")
	_, err = q2.Claim("mac", Claimant{Agent: "a", RunID: "r1", RunPID: 4242})
	assert.NoError(t, err, "a run already on the entry asks again as before")
	st, _ := q2.Status("mac")
	require.Len(t, st.Holders, 1)
	assert.Equal(t, []string{"r1", "r2"}, st.Holders[0].Runs, "the refused run was not added")

	// the lease: renewed under the cap, left to run out at it
	c2.add(HoldCap - PiggybackCap - 2*time.Minute) // now one minute under the cap since the grant
	_, err = q2.Renew("mac", "a")
	require.NoError(t, err, "under the total-hold cap the lease is renewed")
	c2.add(2 * time.Minute)
	before, _ := q2.Status("mac")
	_, err = q2.Renew("mac", "a")
	assert.ErrorIs(t, err, ErrHoldTooLong, "at the cap with someone waiting the lease is not renewed")
	e, extended, err := q2.RenewIfLow("mac", "a")
	require.NoError(t, err)
	assert.False(t, extended, "a sweep's renewal is not extended either")
	assert.Equal(t, before.Holders[0].Lease, e.Lease, "the lease is untouched")

	// the waiter leaves: the cap no longer applies
	require.NoError(t, q2.Release("mac", "b")) // b was waiting; Release drops its place
	_, err = q2.Renew("mac", "a")
	assert.NoError(t, err, "with no one waiting the hold is renewed again")
}
