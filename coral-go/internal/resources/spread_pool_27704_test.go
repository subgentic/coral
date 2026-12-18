package resources

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// #27704 item 2: a pool claim shows in the pool's holders and in its member's: the box counted it twice (SLOTS 2, HELD NOW 3).
func TestSpreadCountsAPoolHoldOnceOnItsBox(t *testing.T) {
	now := time.Date(2026, 12, 18, 8, 0, 0, 0, time.UTC)
	q, err := resourcequeue.New(resourcequeue.Config{Now: func() time.Time { return now }})
	require.NoError(t, err)
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "mac", Slots: 1, Where: resourcequeue.WhereHere}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "mini", Slots: 2, Where: resourcequeue.WhereRemote, Facts: map[string]string{resourcequeue.RunnerFact: "yes"}}))
	require.NoError(t, q.Define(resourcequeue.Resource{Key: "go-pool", Members: []string{"mac", "mini"}}))
	_, err = q.Claim("mini", resourcequeue.Claimant{Agent: "direct"})
	require.NoError(t, err)
	var via resourcequeue.Result
	for i := 0; i < 2; i++ { // the pool picks the least used: mac, then mini
		via, err = q.Claim("go-pool", resourcequeue.Claimant{Agent: []string{"p1", "p2"}[i]})
		require.NoError(t, err)
	}
	rep := BuildSpread(nil, q.All(), now.Add(-time.Hour), now)
	held := map[string]int{}
	for _, b := range rep.Boxes {
		held[b.Box] = b.Held
		assert.LessOrEqual(t, b.Held, b.Slots, b.Box)
	}
	assert.Equal(t, 2, held["mini"], "the direct hold and one pool hold (%s)", via.Entry.Member)
	assert.Equal(t, 1, held["mac"])
}
