package resources

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27680: a sweep renewed every active holder each time, one write each, so a poll moved every lease to now+max.

func TestASweepLeavesALeaseWithMoreThanHalfLeftAlone(t *testing.T) {
	g := newHookRig(t)
	require.Equal(t, "", g.h.Before(t.Context(), "s-a", "s-a", "call-1", heavy)) // a call is open: the hold stays
	st, _ := g.m.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1)
	lease0, renews0 := st.Holders[0].Lease, st.Holders[0].Renews

	for i := 0; i < 5; i++ {
		g.add(time.Minute) // a 30-minute lease, 5 minutes in
	}
	st, _ = g.m.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1)
	assert.Equal(t, lease0, st.Holders[0].Lease, "the lease was not moved")
	assert.Equal(t, renews0, st.Holders[0].Renews, "and no renewal was written")
}

func TestASweepRenewsALeaseThatIsPastHalf(t *testing.T) {
	g := newHookRig(t)
	require.Equal(t, "", g.h.Before(t.Context(), "s-a", "s-a", "call-1", heavy))
	st, _ := g.m.Queue().Status("mac-heavy")
	renews0 := st.Holders[0].Renews
	g.add(20 * time.Minute) // 10 of 30 minutes left
	st, _ = g.m.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1, "the hold is still there")
	assert.Greater(t, st.Holders[0].Renews, renews0, "past half the lease is extended")
	assert.True(t, st.Holders[0].Lease.After(g.clock().Add(25*time.Minute)), "to a full lease from now")
}
