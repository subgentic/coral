package resources

import (
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"path/filepath"
	"testing"
	"time"
)

func TestSpreadReplaysSlotCapsAndDrainCycles(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	at := func(m int) time.Time { return now.Add(-time.Duration(m) * time.Minute) }
	for _, tc := range []struct {
		name     string
		capacity int
		held     time.Duration
	}{{"cap then restore", 1, 30 * time.Minute}, {"drain then undrain", 0, 0}} {
		t.Run(tc.name, func(t *testing.T) {
			all := spreadFixture()
			all[1].Resource.Slots = 6
			evs := []resourcequeue.Event{
				{At: at(30), Kind: "capacity", Resource: "epoch", Capacity: tc.capacity, PreviousCapacity: 6},
				{At: at(10), Kind: "granted", Resource: "mac", Via: "hook", Wait: 10 * time.Minute},
				{At: at(5), Kind: "capacity", Resource: "epoch", Capacity: 6, PreviousCapacity: tc.capacity},
			}
			if tc.held > 0 {
				evs = append(evs, resourcequeue.Event{At: now, Kind: "released", Resource: "epoch", Held: tc.held})
			}
			r := BuildSpread(evs, all, at(25), now)
			assert.Empty(t, r.LongWaits, "later capacity must not make an earlier capped or drained box look free")
		})
	}
}
func TestSpreadDoesNotOfferCurrentlyDrainedBox(t *testing.T) {
	now := time.Now()
	all := spreadFixture()
	all[1].Resource.Drained = true
	all[3].Queue = []resourcequeue.Entry{{Resource: "go-pool", Enqueued: now.Add(-10 * time.Minute), Claimant: resourcequeue.Claimant{Via: "hook"}}}
	all[0].Holders = []resourcequeue.Entry{{ID: 1, Granted: now.Add(-time.Hour)}}
	assert.Empty(t, BuildSpread(nil, all, now.Add(-time.Hour), now).LongWaits)
}

func TestSpreadCountsAFreeSlotAfterCapacityIsRestored(t *testing.T) {
	now := time.Now()
	at := func(m int) time.Time { return now.Add(-time.Duration(m) * time.Minute) }
	all := spreadFixture()
	all[1].Resource.Slots = 6
	evs := []resourcequeue.Event{
		{At: at(30), Kind: "capacity", Resource: "epoch", Capacity: 0, PreviousCapacity: 6},
		{At: at(12), Kind: "capacity", Resource: "epoch", Capacity: 6, PreviousCapacity: 0},
		{At: at(10), Kind: "granted", Resource: "mac", Via: "hook", Wait: 10 * time.Minute},
	}
	assert.Len(t, BuildSpread(evs, all, at(25), now).LongWaits, 1)
}

func TestCapacityChangesSurviveHistoryReload(t *testing.T) {
	dir := t.TempDir()
	m := openWithHistory(t, dir)
	for _, r := range []resourcequeue.Resource{
		{Key: "mac", Slots: 6}, {Key: "mac", Slots: 1}, {Key: "mac", Slots: 1, Drained: true}, {Key: "mac", Slots: 6, Drained: true}, {Key: "mac", Slots: 6},
	} {
		require.NoError(t, m.Queue().Define(r))
	}
	m.History().Flush()
	m.Close()
	h, err := OpenHistory(filepath.Join(dir, "resource_history.db"))
	require.NoError(t, err)
	defer h.Close()
	events, err := h.Events(time.Now().Add(-time.Hour), time.Now().Add(time.Hour))
	require.NoError(t, err)
	require.Len(t, events, 5)
	previous := []int{1, 6, 1, 0, 0}
	current := []int{6, 1, 0, 0, 6}
	for i, e := range events {
		assert.Equal(t, "capacity", e.Kind)
		assert.Equal(t, previous[i], e.PreviousCapacity)
		assert.Equal(t, current[i], e.Capacity)
	}
}
