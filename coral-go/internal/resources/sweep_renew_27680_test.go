package resources

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/proctree"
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

// #27814: a hand claim whose work still runs (handBind) was extended on every sweep, one write each, as the auto hold was before #27680.
func TestAHandClaimWhoseWorkRunsIsNotRewrittenWhileMostOfItsLeaseIsLeft(t *testing.T) {
	g := newHookRig(t) // a 30 minute lease
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, Command: "claude"}, proctree.Proc{PID: 500, PPID: agentPID, Command: "bash -c claim; ssh mini run"},
		proctree.Proc{PID: 501, PPID: 500, Command: "coral-board resource claim mac-heavy"})
	g.bgClaim("s-a", "Agent A", "call-1", 500)
	g.dropProc(501)
	g.addProc(proctree.Proc{PID: 502, PPID: 500, Command: "ssh mini run"}) // the work the call started, still going
	st, _ := g.m.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1)
	lease0, renews0 := st.Holders[0].Lease, st.Holders[0].Renews

	for i := 0; i < 10; i++ {
		g.add(time.Minute) // 10 of 30 minutes in: more than half left throughout
	}
	st, _ = g.m.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1)
	assert.Equal(t, lease0, st.Holders[0].Lease, "the lease was not moved")
	assert.Equal(t, renews0, st.Holders[0].Renews, "and no renewal was written")

	g.add(10 * time.Minute) // 20 in: 10 left, under half
	st, _ = g.m.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1, "the work runs: still held")
	assert.Greater(t, st.Holders[0].Renews, renews0, "a lease under half is renewed")
	assert.True(t, st.Holders[0].Lease.After(g.clock().Add(25*time.Minute)), "to a full lease from now")
}

func TestARepeatedClaimCallDoesNotRewriteALeaseWithMoreThanHalfLeft(t *testing.T) {
	g := newHookRig(t)
	require.Equal(t, "", g.h.Before(t.Context(), "s-a", "s-a", "call-1", heavy))
	st, _ := g.m.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1)
	renews0 := st.Holders[0].Renews
	g.add(time.Minute)
	require.Equal(t, "", g.h.Before(t.Context(), "s-a", "s-a", "call-2", heavy)) // the agent came back with another call under the same hold
	st, _ = g.m.Queue().Status("mac-heavy")
	require.Len(t, st.Holders, 1)
	assert.Equal(t, renews0, st.Holders[0].Renews, "the second call wrote no renewal")
}
