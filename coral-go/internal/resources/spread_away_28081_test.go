package resources

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #28081: a waiter that went away keeps its place but is not waiting. The report counted such a place as a long wait that a free box could have ended (go-pool 573 s, 614 s, cdp-pool 730 s, from the Queue Watcher).
func TestAPlaceKeptForAnAgentThatDidNotComeBackIsNotALongWait(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	at := func(m int) time.Time { return now.Add(time.Duration(-m) * time.Minute) }
	evs := []resourcequeue.Event{
		{At: at(20), Kind: "stepped_away", Resource: "go-pool", Agent: "a", Entry: 7},
		// the grace ran out 10 minutes later: epoch (2 slots, runner=yes) stood empty the whole time
		{At: at(10), Kind: "cancelled", Why: "away", Resource: "go-pool", Agent: "a", Entry: 7, Via: "hook", Wait: 10*time.Minute + 5*time.Second},
	}
	r := BuildSpread(evs, spreadFixture(), at(240), now)
	assert.Empty(t, r.LongWaits)
	assert.True(t, r.AcceptedWaits)
}

func TestTheTimeAnAgentWasAwayIsNotWaitingWhenItIsGrantedAfterItsReturn(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	at := func(m int) time.Time { return now.Add(time.Duration(-m) * time.Minute) }
	evs := []resourcequeue.Event{
		{At: at(30), Kind: "stepped_away", Resource: "go-pool", Agent: "a", Entry: 8},
		{At: at(12), Kind: "returned", Resource: "go-pool", Agent: "a", Entry: 8},
		// enqueued 20 minutes before the grant, away for 18 of them: 2 minutes of waiting
		{At: at(10), Kind: "granted", Resource: "go-pool", Member: "epoch", Agent: "a", Entry: 8, Via: "hook", Pattern: "go test ./...", Wait: 20 * time.Minute},
	}
	r := BuildSpread(evs, spreadFixture(), at(240), now)
	assert.Empty(t, r.LongWaits)

	// the same wait with no away span (an older record) is still the long wait it was
	old := []resourcequeue.Event{
		{At: at(10), Kind: "granted", Resource: "go-pool", Member: "epoch", Agent: "a", Entry: 9, Via: "hook", Pattern: "go test ./...", Wait: 20 * time.Minute},
	}
	r = BuildSpread(old, spreadFixture(), at(240), now)
	require.Len(t, r.LongWaits, 1)
	assert.Equal(t, int64(1200), r.LongWaits[0].WaitedS)
}

func TestALiveWaiterThatIsAwayOrSkippedIsNotAWait(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	all := spreadFixture()
	long := now.Add(-12 * time.Minute)
	all[3].Queue = []resourcequeue.Entry{
		{ID: 1, Resource: "go-pool", Enqueued: long, Away: now.Add(5 * time.Minute)},
		{ID: 2, Resource: "go-pool", Enqueued: long, Skipped: "away"},
	}
	r := BuildSpread(nil, all, now.Add(-time.Hour), now)
	assert.Empty(t, r.LongWaits)

	all[3].Queue = append(all[3].Queue, resourcequeue.Entry{ID: 3, Resource: "go-pool", Enqueued: long})
	r = BuildSpread(nil, all, now.Add(-time.Hour), now)
	require.Len(t, r.LongWaits, 1, "one that is here and waiting still counts")
}

func TestALiveWaiterThatCameBackIsNotCalledLongForTheTimeItWasAway(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	at := func(m int) time.Time { return now.Add(time.Duration(-m) * time.Minute) }
	all := spreadFixture()
	all[3].Queue = []resourcequeue.Entry{{ID: 5, Resource: "go-pool", Enqueued: at(12)}} // 12 minutes in line, 9 of them away
	evs := []resourcequeue.Event{
		{At: at(11), Kind: "stepped_away", Resource: "go-pool", Agent: "a", Entry: 5},
		{At: at(2), Kind: "returned", Resource: "go-pool", Agent: "a", Entry: 5},
	}
	r := BuildSpread(evs, all, now.Add(-time.Hour), now)
	assert.Empty(t, r.LongWaits)
}
