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

// Task #24441: a place counts only the waiters ahead that could be granted the slot, and a status says why a skipped one is skipped.

func skipFixture(t *testing.T) (*Queue, *clock) {
	t.Helper()
	c := &clock{t: time.Date(2026, 12, 5, 8, 0, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now, AgeStep: -1})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "mac-heavy", Slots: 1, Machine: "mac", Facts: map[string]string{"os": "mac"}}))
	require.NoError(t, q.Define(Resource{Key: "cdp-pool", Members: []string{"mac-heavy"}}))
	poolClaim(t, q, "mac-heavy", "holder", 0)
	return q, c
}

func TestAWaiterThatCannotTakeTheSlotDoesNotRaiseALaterOnesPlace(t *testing.T) {
	q, c := skipFixture(t)
	// a pool entry made when another member had the fact stays in line; the Mac now lacks it. Put it there directly.
	q.mu.Lock()
	q.entries = append(q.entries, &Entry{ID: 900, Resource: "cdp-pool", Claimant: Claimant{Agent: "needy", Needs: []string{"os=linux"}}, Enqueued: q.now(), Polled: q.now()})
	q.nextID = 901
	q.mu.Unlock()
	c.add(time.Minute)
	later := poolClaim(t, q, "cdp-pool", "later", 0)
	assert.Equal(t, 1, later.Place, "the waiter ahead of it cannot take the Mac's slot: it is not ahead of it")
	st, _ := q.Status("mac-heavy")
	require.Len(t, st.Queue, 2, "the skipped waiter is still shown")
	assert.Equal(t, "needy", st.Queue[0].Agent)
	assert.Contains(t, st.Queue[0].Skipped, "mac-heavy lacks os=linux", "and says which fact")
	assert.Empty(t, st.Queue[1].Skipped)
	assert.Equal(t, 1, st.Queue[1].Place)
}

func TestAnAwayWaiterIsSkippedAndSaysSo(t *testing.T) {
	q, c := skipFixture(t)
	poolClaim(t, q, "cdp-pool", "gone", 0)
	require.NoError(t, q.Leave("cdp-pool", "gone", 5*time.Minute)) // its wait ended: its place is kept
	c.add(time.Minute)
	later := poolClaim(t, q, "mac-heavy", "later", 0)
	assert.Equal(t, 1, later.Place, "an away waiter does not count ahead of it, as a grant skips it")
	ps, _ := q.Status("cdp-pool")
	require.Len(t, ps.Queue, 2)
	assert.Equal(t, "gone", ps.Queue[0].Agent)
	assert.Contains(t, ps.Queue[0].Skipped, "away")
	assert.Equal(t, 1, ps.Queue[0].Place, "and it keeps its own place")
}

func TestAVetoedMemberSkipsAPoolWaiterAndTheStatusSaysWhy(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 5, 8, 0, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now, AgeStep: -1, Veto: func(m Resource, _ Entry) bool { return m.Key == "mac-heavy" }})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "mac-heavy", Slots: 1, Machine: "mac"}))
	require.NoError(t, q.Define(Resource{Key: "cdp-pool", Members: []string{"mac-heavy"}}))
	poolClaim(t, q, "mac-heavy", "holder", 0)
	poolClaim(t, q, "cdp-pool", "p1", 0)
	c.add(time.Minute)
	d := poolClaim(t, q, "mac-heavy", "d1", 0)
	assert.Equal(t, 1, d.Place, "the pool waiter cannot be given the vetoed Mac: the direct claim is next")
	st, _ := q.Status("cdp-pool")
	assert.Contains(t, st.Queue[0].Skipped, "closed to new pool claims")
	require.NoError(t, q.Release("mac-heavy", "holder"))
	assert.ElementsMatch(t, []string{"d1"}, holders(t, q, "mac-heavy"), "which is what the grant does too")
}

func TestAnEligibleWaiterAheadStillCounts(t *testing.T) {
	q, c := skipFixture(t)
	poolClaim(t, q, "cdp-pool", "p1", 0)
	c.add(time.Minute)
	d := poolClaim(t, q, "mac-heavy", "d1", 0)
	assert.Equal(t, 2, d.Place)
	st, _ := q.Status("mac-heavy")
	assert.Empty(t, st.Queue[0].Skipped)
	assert.Empty(t, st.Queue[1].Skipped)
}
