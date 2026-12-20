package resources

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

func TestAWaitingClaimIsToldOfAFreeOverflowBox(t *testing.T) {
	res := func(key string, slots int, members, overflow []string, held int) resourcequeue.Status {
		st := resourcequeue.Status{Resource: resourcequeue.Resource{Key: key, Slots: slots, Members: members, OverflowFor: overflow}}
		for range held {
			st.Holders = append(st.Holders, resourcequeue.Entry{})
		}
		return st
	}
	all := []resourcequeue.Status{
		res("mac-light", 1, nil, nil, 1),
		res("cloud-pool", 0, []string{"mac-light"}, nil, 0),
		res("win", 4, nil, []string{"cloud-pool", "go-pool"}, 1),
	}
	for _, name := range []string{"cloud-pool", "mac-light"} { // the pool itself, and a member claimed by name
		got := Steer(all, name, "Dev", false, "")
		assert.Contains(t, got, "win is free (3 of 4 slots)", name)
		assert.Contains(t, got, "Coral does not send your run there", name)
	}
	assert.Empty(t, Steer(all, "cloud-pool", "Dev", true, ""), "a granted claim")
	assert.Contains(t, Steer(all, "cloud-pool", "Dev", false, "hook"), "win is free (3 of 4 slots)", "the hook's own claim is told the overflow box is free (task #28362), not steered to a pool")
	assert.Empty(t, Steer(all, "cdp-pool", "Dev", false, ""), "not named as overflow for it")
	all[2] = res("win", 1, nil, []string{"cloud-pool"}, 1)
	assert.Empty(t, Steer(all, "cloud-pool", "Dev", false, ""), "the overflow box is full")
}

// The owner of a place whose claim command ended is told once, not at every reap.
func TestASkippedPlaceIsToldToItsOwnerOnce(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	var told []string
	m, err := Open(Options{Now: func() time.Time { return now }, Skipped: func(agent, session, resource string) { told = append(told, agent+" "+session+" "+resource) }})
	require.NoError(t, err)
	defer m.Close()
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{Key: "mac", Slots: 1}))
	ctx := t.Context()
	_, err = m.ClaimPolling(ctx, "mac", "A", "")
	require.NoError(t, err)
	res, err := m.ClaimPolling(WithSession(ctx, "claude-b"), "mac", "B", "")
	require.NoError(t, err)
	require.False(t, res.Granted)
	_, err = m.ClaimPolling(ctx, "mac", "B", "") // a second poll: the place counts as polled
	require.NoError(t, err)
	now = now.Add(resourcequeue.WaitStale + time.Second)
	for range 2 {
		_, err = m.Queue().Reap()
		require.NoError(t, err)
	}
	assert.Equal(t, []string{"B claude-b mac"}, told)
}

func TestOverflowForIsKeptOnARedefineAndClearedByNone(t *testing.T) {
	m, err := Open(Options{})
	require.NoError(t, err)
	defer m.Close()
	q := m.Queue()
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "win", Slots: 4, OverflowFor: []string{"cdp-pool"}}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "win", Slots: 2}))
	st, err := q.Status("win")
	require.NoError(t, err)
	assert.Equal(t, []string{"cdp-pool"}, st.Resource.OverflowFor)
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "win", Slots: 2, OverflowFor: []string{resourcequeue.OverflowNone}}))
	st, err = q.Status("win")
	require.NoError(t, err)
	assert.Empty(t, st.Resource.OverflowFor)
	assert.Error(t, q.Define(resourcequeue.Resource{Key: "win", Slots: 2, OverflowFor: []string{"win"}}), "not overflow for itself")
}

// An agent that may not claim the overflow box is not told it is free (#27179).
func TestAnOverflowBoxIsNotOfferedToAnAgentNotAllowedOnIt(t *testing.T) {
	all := []resourcequeue.Status{
		{Resource: resourcequeue.Resource{Key: "go-pool", Members: []string{"mac"}}},
		{Resource: resourcequeue.Resource{Key: "win", Slots: 4, OverflowFor: []string{"go-pool"}, Allowed: []string{"Lead"}}},
	}
	assert.Contains(t, Steer(all, "go-pool", "Lead", false, ""), "win is free")
	assert.Empty(t, Steer(all, "go-pool", "Dev", false, ""))
}
