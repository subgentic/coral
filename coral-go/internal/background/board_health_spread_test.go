package background

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #24197: the check names a resource whose waiters have waited over 2 minutes while a capable box is free.
func TestSpreadWaitItemsFlagAWaitWhileACapableBoxIsFree(t *testing.T) {
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	wait := func(min int, via string) resourcequeue.Entry {
		return resourcequeue.Entry{Enqueued: now.Add(-time.Duration(min) * time.Minute), Claimant: resourcequeue.Claimant{Agent: "a", Via: via}}
	}
	mac := resourcequeue.Status{Resource: resourcequeue.Resource{Key: "mac-heavy", Slots: 1, Where: resourcequeue.WhereHere}, Holders: []resourcequeue.Entry{{}}, Queue: []resourcequeue.Entry{wait(5, "")}}
	epoch := resourcequeue.Status{Resource: resourcequeue.Resource{Key: "epoch-go", Slots: 2, Where: resourcequeue.WhereRemote, Facts: map[string]string{"runner": "yes"}}}
	pool := resourcequeue.Status{Resource: resourcequeue.Resource{Key: "cdp-pool", Members: []string{"mac-heavy", "epoch-go"}}}

	items := spreadWaitItems([]resourcequeue.Status{mac, epoch, pool}, now)
	if assert.Len(t, items, 1) {
		assert.Contains(t, items[0].Problem, "mac-heavy while epoch-go has a free slot")
		assert.Equal(t, "spreadwait|mac-heavy", items[0].Key)
	}
	mac.Queue = []resourcequeue.Entry{wait(1, "")}
	assert.Empty(t, spreadWaitItems([]resourcequeue.Status{mac, epoch, pool}, now), "under 2 minutes is not flagged")
	mac.Queue = []resourcequeue.Entry{wait(5, "hook")}
	epoch.Resource.Facts = nil
	assert.Empty(t, spreadWaitItems([]resourcequeue.Status{mac, epoch, pool}, now), "a hook claim is not sent to a box without runner=yes, so it is not 'free' for it")
}
