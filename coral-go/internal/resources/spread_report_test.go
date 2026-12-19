package resources

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

func spreadFixture() []resourcequeue.Status {
	yes := map[string]string{resourcequeue.RunnerFact: "yes"}
	return []resourcequeue.Status{
		{Resource: resourcequeue.Resource{Key: "mac", Slots: 1, Where: resourcequeue.WhereHere}},
		{Resource: resourcequeue.Resource{Key: "epoch", Slots: 2, Where: resourcequeue.WhereRemote, Facts: yes}},
		{Resource: resourcequeue.Resource{Key: "mini", Slots: 1, Where: resourcequeue.WhereRemote}}, // no runner=yes: never counted as capable
		{Resource: resourcequeue.Resource{Key: "go-pool", Members: []string{"mac", "epoch", "mini"}}},
	}
}

// Task #24213: runs per box and kind, a long wait that a free capable box could have ended, and the fallback after a setup fault.
func TestSpreadReportCountsRunsLongWaitsAndFallbacks(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	at := func(m int) time.Time { return now.Add(time.Duration(-m) * time.Minute) }
	evs := []resourcequeue.Event{
		{At: at(100), Kind: "granted", Resource: "go-pool", Member: "epoch", Via: "hook", Pattern: "go test ./..."},
		{At: at(99), Kind: "granted", Resource: "go-pool", Member: "mac", Via: "hook", Pattern: "go test ./x"},
		{At: at(98), Kind: "granted", Resource: "go-pool", Member: "mac", Via: "hook", Pattern: "npm run test:cloud"},
		// a 20 minute wait on the mac while epoch (2 slots, runner=yes) stood empty the whole time
		{At: at(60), Kind: "granted", Resource: "mac", Agent: "a", Via: "hook", Pattern: "make test", Wait: 20 * time.Minute},
		{At: at(40), Kind: "released", Resource: "mac", Agent: "a", Held: 20 * time.Minute},
		// a setup fault of agent c on epoch, then c's claim on the mac 2 minutes later
		{At: at(20), Kind: "unhealthy", Resource: "go-pool", Member: "epoch", Agent: "c", Held: 15 * time.Minute},
		{At: at(18), Kind: "granted", Resource: "mac", Agent: "c", Via: "hook", Pattern: "go test ./y"},
	}
	r := BuildSpread(evs, spreadFixture(), at(240), now)
	byBox := map[string]SpreadBox{}
	for _, b := range r.Boxes {
		byBox[b.Box] = b
	}
	assert.Equal(t, 1, byBox["epoch"].TestRuns)
	assert.Equal(t, map[string]int{"go test": 1}, byBox["epoch"].ByKind)
	assert.Equal(t, 2, byBox["mac"].ByKind["go test"], "one through the pool and the fallback")
	assert.Equal(t, 1, byBox["mac"].ByKind["test:cloud"])
	assert.Equal(t, 2, r.BoxesUsed, "epoch and the mac ran test commands; the mini did not")
	assert.Equal(t, 1, r.SetupFaults)
	require.Len(t, r.Fallbacks, 1)
	assert.Equal(t, "mac", r.Fallbacks[0].Resource)
	assert.Equal(t, "epoch", r.Fallbacks[0].Box)
	require.Len(t, r.LongWaits, 1)
	assert.Equal(t, "epoch", r.LongWaits[0].FreeBox)
	assert.Equal(t, int64(1200), r.LongWaits[0].WaitedS)
	assert.False(t, r.AcceptedFalls)
	assert.False(t, r.AcceptedWaits)
	assert.False(t, r.AcceptedBoxes)
}

func TestSpreadReportIgnoresAWaitWhenNoCapableBoxWasFree(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	at := func(m int) time.Time { return now.Add(time.Duration(-m) * time.Minute) }
	evs := []resourcequeue.Event{
		// epoch's two slots held for the whole wait; the mini is free but has no runner=yes
		{At: at(10), Kind: "released", Resource: "go-pool", Member: "epoch", Agent: "x", Held: 60 * time.Minute},
		{At: at(10), Kind: "released", Resource: "go-pool", Member: "epoch", Agent: "y", Held: 60 * time.Minute},
		{At: at(50), Kind: "granted", Resource: "mac", Agent: "a", Via: "hook", Wait: 20 * time.Minute},
	}
	r := BuildSpread(evs, spreadFixture(), at(240), now)
	assert.Empty(t, r.LongWaits)
	assert.True(t, r.AcceptedWaits)
}

func TestLiveWaitIsCountedOnlyUnderItsOwnResource(t *testing.T) {
	now := time.Date(2026, 12, 18, 7, 0, 0, 0, time.UTC)
	all := spreadFixture()
	waiter := resourcequeue.Entry{Resource: "go-pool", Enqueued: now.Add(-10 * time.Minute)}
	for i := range all {
		all[i].Queue = []resourcequeue.Entry{waiter}
	}
	report := BuildSpread(nil, all, now.Add(-time.Hour), now)
	require.Len(t, report.LongWaits, 1)
	assert.Equal(t, "go-pool", report.LongWaits[0].Resource)
}

// #27932: events are read only from since. A wait that began before since saw a free box in the part of it before since (nothing is known there) and was reported as a long wait the box could have ended.
func TestAWaitThatBeganBeforeSinceIsNotCalledLongOnTheStrengthOfTheTimeBeforeIt(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	since := now.Add(-30 * time.Minute)
	evs := []resourcequeue.Event{
		// epoch's two slots are held from 30 s after since until 10 minutes ago
		{At: now.Add(-10 * time.Minute), Kind: "released", Resource: "go-pool", Member: "epoch", Agent: "x", Held: 19*time.Minute + 30*time.Second},
		{At: now.Add(-10 * time.Minute), Kind: "released", Resource: "go-pool", Member: "epoch", Agent: "y", Held: 19*time.Minute + 30*time.Second},
		// the wait began 35 minutes ago, 5 minutes before since, and ended 10 minutes ago
		{At: now.Add(-10 * time.Minute), Kind: "granted", Resource: "mac", Agent: "a", Via: "hook", Wait: 25 * time.Minute},
	}
	r := BuildSpread(evs, spreadFixture(), since, now)
	assert.Empty(t, r.LongWaits, "inside [since, now] no box was free for a minute")
}
