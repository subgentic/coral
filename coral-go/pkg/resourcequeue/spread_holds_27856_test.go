package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27856: two pool claims seconds apart both landed on mini (2 of 2, 5 per core) while epoch-go sat idle with free slots, because the order looked only at the hour's history. A member that holds slots goes after one that holds none.

func holdsQueue(t *testing.T) (*Queue, *clock) {
	t.Helper()
	c := &clock{t: time.Date(2026, 12, 18, 20, 23, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "mini", Slots: 2, Weight: 8}))
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 6, Weight: 36}))
	require.NoError(t, q.Define(Resource{Key: "cdp-pool", Members: []string{"mini", "epoch-go"}}))
	return q, c
}

func TestAHoldOnMiniSendsTheNextPoolClaimToEpoch(t *testing.T) {
	q, c := holdsQueue(t)
	// mini has done almost no work in the hour and epoch a lot, so by history alone mini goes first, as in the incident
	q.spans = map[string][]span{"epoch-go": {{c.t.Add(-50 * time.Minute), c.t.Add(-10 * time.Minute)}}}
	r, err := q.Claim("cdp-pool", Claimant{Agent: "a1"})
	require.NoError(t, err)
	require.True(t, r.Granted)
	require.Equal(t, "mini", r.Entry.Member, "history alone: the idle-for-an-hour box goes first")
	c.t = c.t.Add(11 * time.Second)
	r, err = q.Claim("cdp-pool", Claimant{Agent: "a2"})
	require.NoError(t, err)
	require.True(t, r.Granted)
	assert.Equal(t, "epoch-go", r.Entry.Member, "mini already holds a slot and epoch-go holds none: the second claim goes to epoch-go")
}

func TestAMemberWithNothingHeldKeepsTheHistorySpread(t *testing.T) {
	q, c := holdsQueue(t)
	q.spans = map[string][]span{"mini": {{c.t.Add(-50 * time.Minute), c.t.Add(-10 * time.Minute)}}}
	r, err := q.Claim("cdp-pool", Claimant{Agent: "a1"})
	require.NoError(t, err)
	assert.Equal(t, "epoch-go", r.Entry.Member, "nothing is held anywhere: the box with less use for its size goes first, as before")
}
