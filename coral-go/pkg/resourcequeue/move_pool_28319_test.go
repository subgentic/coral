package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28319: resource move on a pool with 4 waiters across sibling pools and members must
// reorder the shared oneLine that Status/list shows and that grants follow, rather than moving
// only within e.Resource's isolated line.
func TestMoveAcrossSiblingPoolsMatchesListAndGrants(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 20, 7, 47, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 1, Weight: 36}))
	require.NoError(t, q.Define(Resource{Key: "mini", Slots: 1, Weight: 8}))
	for _, p := range []string{"cdp-pool", "go-pool", "cloud-pool"} {
		require.NoError(t, q.Define(Resource{Key: p, Members: []string{"epoch-go", "mini"}}))
	}

	// Fill both member slots so all 4 waiters queue behind them.
	h1 := poolClaim(t, q, "epoch-go", "Holder1", 0)
	require.True(t, h1.Granted)
	h2 := poolClaim(t, q, "mini", "Holder2", 0)
	require.True(t, h2.Granted)

	// 4 waiters across sibling pools (matching the 2026-12-20 07:47Z cdp-pool incident):
	// Backend Dev (#1, go-pool, high), DevOps (#2, cdp-pool, med),
	// Frontend Dev 9 (#3, cdp-pool, med), Backend Dev 2 (#4, go-pool, low).
	wBD := poolClaim(t, q, "go-pool", "Backend Dev", 20)
	c.add(time.Second)
	wDO := poolClaim(t, q, "cdp-pool", "DevOps", 10)
	c.add(time.Second)
	_ = poolClaim(t, q, "cdp-pool", "Frontend Dev 9", 10)
	c.add(time.Second)
	wBD2 := poolClaim(t, q, "go-pool", "Backend Dev 2", 0)

	orderOf := func(key string) []string {
		st, err := q.Status(key)
		require.NoError(t, err)
		return names(st.Queue)
	}
	assertAllViews := func(want []string, msg string) {
		t.Helper()
		for _, k := range []string{"cdp-pool", "go-pool", "cloud-pool", "epoch-go", "mini"} {
			assert.Equal(t, want, orderOf(k), "%s (%s)", msg, k)
		}
	}

	assertAllViews([]string{"Backend Dev", "DevOps", "Frontend Dev 9", "Backend Dev 2"}, "initial order")

	// Move DevOps (cdp-pool) to first ahead of Backend Dev (go-pool).
	require.NoError(t, q.Move(wDO.Entry.ID, "first"))
	assertAllViews([]string{"DevOps", "Backend Dev", "Frontend Dev 9", "Backend Dev 2"}, "after move DevOps first")

	// Move Backend Dev (go-pool) down one place: must swap with Frontend Dev 9 (cdp-pool), not jump over it to Backend Dev 2.
	require.NoError(t, q.Move(wBD.Entry.ID, "down"))
	assertAllViews([]string{"DevOps", "Frontend Dev 9", "Backend Dev", "Backend Dev 2"}, "after move Backend Dev down")

	// Move Backend Dev 2 (go-pool) up one place: must swap with Backend Dev (go-pool), staying behind DevOps and Frontend Dev 9.
	require.NoError(t, q.Move(wBD2.Entry.ID, "up"))
	assertAllViews([]string{"DevOps", "Frontend Dev 9", "Backend Dev 2", "Backend Dev"}, "after move Backend Dev 2 up")

	// Move DevOps down one place: swaps with Frontend Dev 9.
	require.NoError(t, q.Move(wDO.Entry.ID, "down"))
	assertAllViews([]string{"Frontend Dev 9", "DevOps", "Backend Dev 2", "Backend Dev"}, "after move DevOps down")

	// Move DevOps back up to first across pools.
	require.NoError(t, q.Move(wDO.Entry.ID, "up"))
	assertAllViews([]string{"DevOps", "Frontend Dev 9", "Backend Dev 2", "Backend Dev"}, "after move DevOps up")

	// Aging and a higher-priority newcomer must not overturn the manual order.
	c.add(45 * time.Minute)
	poolClaim(t, q, "cloud-pool", "Newcomer", 30)
	assertAllViews([]string{"DevOps", "Frontend Dev 9", "Backend Dev 2", "Backend Dev", "Newcomer"}, "after aging and urgent newcomer")

	// Grants must follow the exact moved order as slots free up.
	require.NoError(t, q.Release("epoch-go", "Holder1"))
	assert.Equal(t, []string{"DevOps"}, holders(t, q, "epoch-go"), "first freed slot goes to DevOps")
	require.NoError(t, q.Release("mini", "Holder2"))
	assert.Equal(t, []string{"Frontend Dev 9"}, holders(t, q, "mini"), "second freed slot goes to Frontend Dev 9")
	require.NoError(t, q.Release("cdp-pool", "DevOps"))
	assert.Equal(t, []string{"Backend Dev 2"}, holders(t, q, "epoch-go"), "third freed slot goes to Backend Dev 2")
	require.NoError(t, q.Release("cdp-pool", "Frontend Dev 9"))
	assert.Equal(t, []string{"Backend Dev"}, holders(t, q, "mini"), "fourth freed slot goes to Backend Dev")
}

// Task #28319: MoveEntry reports Moved=false on boundary no-ops (already first/last in its shared line),
// and moving an entry on one member of a multi-member pool preserves the order of disjoint-member waiters
// without pin ties or inversions.
func TestMoveEntryReportsNoOpAndPreservesDisjointMemberOrder(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 20, 7, 50, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now, AgeStep: -1})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 1}))
	require.NoError(t, q.Define(Resource{Key: "mini", Slots: 1}))
	require.NoError(t, q.Define(Resource{Key: "cdp-pool", Members: []string{"epoch-go", "mini"}}))

	require.True(t, poolClaim(t, q, "epoch-go", "H1", 0).Granted)
	require.True(t, poolClaim(t, q, "mini", "H2", 0).Granted)

	wMini := poolClaim(t, q, "mini", "MiniOnly", 0)
	c.add(time.Second)
	_ = poolClaim(t, q, "cdp-pool", "PoolWaiter", 0)
	c.add(time.Second)
	wEpoch := poolClaim(t, q, "epoch-go", "EpochOnly", 0)
	c.add(time.Second)
	wPool2 := poolClaim(t, q, "cdp-pool", "PoolWaiter2", 0)

	orderOf := func(key string) []string {
		st, err := q.Status(key)
		require.NoError(t, err)
		return names(st.Queue)
	}

	// Moving an already-first entry reports Moved=false.
	res, err := q.MoveEntry(wMini.Entry.ID, "first")
	require.NoError(t, err)
	assert.False(t, res.Moved)
	assert.Equal(t, 1, res.From)
	assert.Equal(t, 1, res.To)
	assert.Equal(t, "mini", res.Resource)

	// Moving an already-last entry down reports Moved=false.
	res, err = q.MoveEntry(wPool2.Entry.ID, "down")
	require.NoError(t, err)
	assert.False(t, res.Moved)
	assert.Equal(t, 4, res.From)
	assert.Equal(t, 4, res.To)

	// Move EpochOnly first on its shared line (epoch-go):
	// oneLine("epoch-go") is [PoolWaiter, EpochOnly, PoolWaiter2] -> [EpochOnly, PoolWaiter, PoolWaiter2].
	// MiniOnly (disjoint from epoch-go) stays #1 on mini and ahead of PoolWaiter without any pin tie.
	res, err = q.MoveEntry(wEpoch.Entry.ID, "first")
	require.NoError(t, err)
	assert.True(t, res.Moved)
	assert.Equal(t, 2, res.From)
	assert.Equal(t, 1, res.To)
	assert.Equal(t, []string{"EpochOnly", "PoolWaiter", "PoolWaiter2"}, orderOf("epoch-go"))
	assert.Equal(t, []string{"MiniOnly", "PoolWaiter", "PoolWaiter2"}, orderOf("mini"))
	assert.Equal(t, []string{"MiniOnly", "EpochOnly", "PoolWaiter", "PoolWaiter2"}, orderOf("cdp-pool"))

	// Now moving EpochOnly up again is a boundary no-op on epoch-go (already #1 for epoch-go).
	res, err = q.MoveEntry(wEpoch.Entry.ID, "up")
	require.NoError(t, err)
	assert.False(t, res.Moved)
	assert.Equal(t, 1, res.From)
	assert.Equal(t, 1, res.To)

	// Grants follow each member's line: epoch-go -> EpochOnly, mini -> MiniOnly.
	require.NoError(t, q.Release("epoch-go", "H1"))
	assert.Equal(t, []string{"EpochOnly"}, holders(t, q, "epoch-go"))
	require.NoError(t, q.Release("mini", "H2"))
	assert.Equal(t, []string{"MiniOnly"}, holders(t, q, "mini"))
}
