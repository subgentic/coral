package resourcequeue

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #27889: one agent held 3 of 6 epoch-go slots at once through cdp-pool, go-pool and cloud-pool while a teammate waited. A pool shares slots with every pool that has one of its members, so the agent's claim on a
// sibling pool is the same hold, not another slot.

func siblingQueue(t *testing.T) *Queue {
	t.Helper()
	c := &clock{t: time.Date(2026, 12, 19, 0, 7, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 2, Weight: 36}))
	require.NoError(t, q.Define(Resource{Key: "mini", Slots: 1, Weight: 8}))
	for _, p := range []string{"cdp-pool", "go-pool", "cloud-pool"} {
		require.NoError(t, q.Define(Resource{Key: p, Members: []string{"epoch-go", "mini"}}))
	}
	return q
}

func TestOneAgentOnThreeSiblingPoolsHoldsOneSlotAndTheWaiterIsServed(t *testing.T) {
	q := siblingQueue(t)
	var first int64
	for i, p := range []string{"cdp-pool", "go-pool", "cloud-pool"} {
		r, err := q.Claim(p, Claimant{Agent: "Frontend Dev 4"})
		require.NoError(t, err)
		require.True(t, r.Granted, p)
		if i == 0 {
			first = r.Entry.ID
		}
		assert.Equal(t, first, r.Entry.ID, "%s: the claim on a sibling pool is the same hold", p)
	}
	held := 0
	for _, e := range q.entries {
		if !e.Waiting() && e.Claimant.Agent == "Frontend Dev 4" {
			held++
		}
	}
	assert.Equal(t, 1, held, "one agent, one slot, across the three pools")
	for _, who := range []string{"Frontend Dev 9", "Frontend Dev 5"} {
		r, err := q.Claim("cdp-pool", Claimant{Agent: who})
		require.NoError(t, err)
		assert.True(t, r.Granted, "%s is given a slot: the other two of the three are free", who)
	}
	r, err := q.Claim("go-pool", Claimant{Agent: "Frontend Dev 2"})
	require.NoError(t, err)
	assert.False(t, r.Granted, "all three slots are held, by three agents: the fourth waits")
}

func TestALoneAgentOnASiblingPoolIsNotSlowed(t *testing.T) {
	q := siblingQueue(t)
	for _, p := range []string{"cdp-pool", "go-pool"} {
		r, err := q.Claim(p, Claimant{Agent: "Frontend Dev 4"})
		require.NoError(t, err)
		assert.True(t, r.Granted, "nobody waits: %s is granted at once", p)
	}
}

func TestASiblingPoolWithoutTheHeldBoxIsAClaimOfItsOwn(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 19, 0, 7, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now})
	require.NoError(t, err)
	for _, m := range []string{"a", "b", "c"} {
		require.NoError(t, q.Define(Resource{Key: m, Slots: 1}))
	}
	require.NoError(t, q.Define(Resource{Key: "p1", Members: []string{"a", "b"}}))
	require.NoError(t, q.Define(Resource{Key: "p2", Members: []string{"b", "c"}}))
	r, err := q.Claim("p1", Claimant{Agent: "x"})
	require.NoError(t, err)
	require.True(t, r.Granted)
	require.Equal(t, "a", r.Entry.Member, "listed order: a first")
	r, err = q.Claim("p2", Claimant{Agent: "x"})
	require.NoError(t, err, "a hold on a, which p2 does not have, is not a wrong target for p2")
	assert.True(t, r.Granted)
}

// #27910: the same agent, still WAITING on one pool, asks a sibling pool: it is the same place in line, not a second one that fill would grant as a second slot.
func TestAWaitingPlaceOnASiblingPoolIsJoinedNotDoubled(t *testing.T) {
	q := siblingQueue(t)
	for _, who := range []string{"Frontend Dev 9", "Frontend Dev 5", "Frontend Dev 6"} {
		r, err := q.Claim("cdp-pool", Claimant{Agent: who})
		require.NoError(t, err)
		require.True(t, r.Granted, who)
	}
	r, err := q.Claim("cdp-pool", Claimant{Agent: "Frontend Dev 4"})
	require.NoError(t, err)
	require.False(t, r.Granted, "the queue is full: Frontend Dev 4 waits")
	first := r.Entry.ID
	for _, p := range []string{"go-pool", "cloud-pool"} {
		r, err = q.Claim(p, Claimant{Agent: "Frontend Dev 4"})
		require.NoError(t, err)
		assert.Equal(t, first, r.Entry.ID, "%s: joins the place already waited for", p)
	}
	n := 0
	for _, e := range q.entries {
		if e.Claimant.Agent == "Frontend Dev 4" {
			n++
		}
	}
	assert.Equal(t, 1, n, "one agent, one place in line")
	require.NoError(t, q.Release("cdp-pool", "Frontend Dev 9"))
	held := 0
	for _, e := range q.entries {
		if !e.Waiting() && e.Claimant.Agent == "Frontend Dev 4" {
			held++
		}
	}
	assert.Equal(t, 1, held, "a freed slot makes one hold, not two")
}

// #27910: pools that differ in members make separate entries: a place waiting on a pool that can grant a box the other pool lacks is not the same place.
func TestAWaitingPlaceOnAPoolWithAnotherMemberIsNotJoined(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 19, 1, 30, 0, 0, time.UTC)}
	q, err := New(Config{Now: c.now})
	require.NoError(t, err)
	require.NoError(t, q.Define(Resource{Key: "epoch-go", Slots: 1}))
	require.NoError(t, q.Define(Resource{Key: "mini", Slots: 1}))
	require.NoError(t, q.Define(Resource{Key: "frontier", Slots: 1}))
	require.NoError(t, q.Define(Resource{Key: "wide", Members: []string{"epoch-go", "mini", "frontier"}}))
	require.NoError(t, q.Define(Resource{Key: "narrow", Members: []string{"epoch-go", "mini"}}))
	for _, who := range []string{"A", "B", "C"} {
		r, err := q.Claim("wide", Claimant{Agent: who})
		require.NoError(t, err)
		require.True(t, r.Granted, who)
	}
	r, err := q.Claim("wide", Claimant{Agent: "D"})
	require.NoError(t, err)
	require.False(t, r.Granted)
	first := r.Entry.ID
	r, err = q.Claim("narrow", Claimant{Agent: "D"})
	require.NoError(t, err)
	assert.NotEqual(t, first, r.Entry.ID, "wide can grant frontier, which narrow lacks: a claim of its own")
}
