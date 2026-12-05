package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #24438: a pool's line and its member's own line are one line. Two direct holders fill the Mac; pool waiters came first, a direct waiter later: every way a Mac slot frees goes to the earliest.

func onePoolFixture(t *testing.T) (*Queue, *clock) {
	t.Helper()
	c := &clock{t: time.Date(2026, 12, 5, 7, 0, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now, AgeStep: -1})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "mac-heavy", Slots: 2, Machine: "mac", MaxLease: 30 * time.Minute}))
	require.NoError(t, q.Define(Resource{Key: "cdp-pool", Members: []string{"mac-heavy"}}))
	poolClaim(t, q, "mac-heavy", "d1", 0)
	poolClaim(t, q, "mac-heavy", "d2", 0)
	return q, c
}

func holders(t *testing.T, q *Queue, key string) []string {
	t.Helper()
	st, err := q.Status(key)
	require.NoError(t, err)
	var out []string
	for _, h := range st.Holders {
		out = append(out, h.Agent)
	}
	return out
}

func TestAPoolWaiterThatCameFirstGetsTheFreedSlotAheadOfALaterDirectClaim(t *testing.T) {
	q, c := onePoolFixture(t)
	poolClaim(t, q, "cdp-pool", "p1", 0)
	c.add(time.Minute)
	poolClaim(t, q, "cdp-pool", "p2", 0)
	c.add(time.Minute)
	poolClaim(t, q, "mac-heavy", "later", 0)
	require.NoError(t, q.Release("mac-heavy", "d1"))
	assert.ElementsMatch(t, []string{"d2", "p1"}, holders(t, q, "mac-heavy"), "the first pool waiter, not the later direct one")
	require.NoError(t, q.Release("mac-heavy", "d2"))
	assert.ElementsMatch(t, []string{"p1", "p2"}, holders(t, q, "mac-heavy"), "and the second pool waiter before the direct one that came after both")
}

func TestADirectClaimThatCameFirstStillBeatsALaterPoolWaiter(t *testing.T) {
	q, c := onePoolFixture(t)
	poolClaim(t, q, "mac-heavy", "first", 0)
	c.add(time.Minute)
	poolClaim(t, q, "cdp-pool", "p1", 0)
	require.NoError(t, q.Release("mac-heavy", "d1"))
	assert.ElementsMatch(t, []string{"d2", "first"}, holders(t, q, "mac-heavy"))
}

func TestAHigherPriorityPoolWaiterBeatsAnEarlierDirectOneAndTheOtherWayRound(t *testing.T) {
	q, c := onePoolFixture(t)
	poolClaim(t, q, "mac-heavy", "direct", 0)
	c.add(time.Minute)
	poolClaim(t, q, "cdp-pool", "poolhi", 20)
	require.NoError(t, q.Release("mac-heavy", "d1"))
	assert.ElementsMatch(t, []string{"d2", "poolhi"}, holders(t, q, "mac-heavy"))

	q2, c2 := onePoolFixture(t)
	poolClaim(t, q2, "cdp-pool", "poollo", 0)
	c2.add(time.Minute)
	poolClaim(t, q2, "mac-heavy", "directhi", 20)
	require.NoError(t, q2.Release("mac-heavy", "d1"))
	assert.ElementsMatch(t, []string{"d2", "directhi"}, holders(t, q2, "mac-heavy"))
}

func TestAnExpiredLeaseHandsTheSlotToTheEarliestAcrossBothLines(t *testing.T) {
	q, c := onePoolFixture(t)
	poolClaim(t, q, "cdp-pool", "p1", 0)
	c.add(time.Minute)
	poolClaim(t, q, "mac-heavy", "later", 0)
	c.add(31 * time.Minute) // both holds' leases ran out
	_, err := q.Reap()
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"p1", "later"}, holders(t, q, "mac-heavy"), "two slots freed: the pool's first and then the direct one")

	q2, c2 := onePoolFixture(t)
	poolClaim(t, q2, "cdp-pool", "p1", 0)
	c2.add(time.Minute)
	poolClaim(t, q2, "cdp-pool", "p2", 0)
	c2.add(time.Minute)
	poolClaim(t, q2, "mac-heavy", "later", 0)
	_, rerr := q2.Renew("mac-heavy", "d2")
	require.NoError(t, rerr)
	c2.add(29 * time.Minute) // d1's lease is out, d2's was renewed
	_, err = q2.Reap()
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"d2", "p1"}, holders(t, q2, "mac-heavy"), "one slot freed by its lease: the earliest, a pool waiter")
}

func TestAPoolHoldGivenBackGoesToTheEarliestOfBothLines(t *testing.T) {
	q, c := onePoolFixture(t)
	require.NoError(t, q.Release("mac-heavy", "d1"))
	poolClaim(t, q, "cdp-pool", "held", 0) // takes the free slot
	poolClaim(t, q, "mac-heavy", "dnext", 0)
	c.add(time.Minute)
	poolClaim(t, q, "cdp-pool", "pnext", 0)
	require.NoError(t, q.Release("cdp-pool", "held"))
	assert.ElementsMatch(t, []string{"d2", "dnext"}, holders(t, q, "mac-heavy"), "dnext came before pnext")
}

func TestAWaitersPlaceIsItsPlaceInTheOneLineWhicheverNameItWaitsOn(t *testing.T) {
	q, c := onePoolFixture(t)
	poolClaim(t, q, "cdp-pool", "p1", 0)
	c.add(time.Minute)
	direct := poolClaim(t, q, "mac-heavy", "dd", 0)
	c.add(time.Minute)
	p2 := poolClaim(t, q, "cdp-pool", "p2", 0)
	assert.Equal(t, 2, direct.Place, "behind p1, which waits on the pool for the same slots")
	assert.Equal(t, 3, p2.Place, "behind p1 and the direct dd: one line, not one per name")
	ms, _ := q.Status("mac-heavy")
	ps, _ := q.Status("cdp-pool")
	order := func(st Status) []string {
		var o []string
		for _, e := range st.Queue {
			o = append(o, e.Agent)
		}
		return o
	}
	assert.Equal(t, []string{"p1", "dd", "p2"}, order(ms), "the member shows the whole line")
	assert.Equal(t, []string{"p1", "dd", "p2"}, order(ps), "and so does the pool")
}
