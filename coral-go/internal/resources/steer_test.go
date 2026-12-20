package resources

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

func st(key string, slots, held int, members, needs []string, facts map[string]string) resourcequeue.Status {
	s := resourcequeue.Status{Resource: resourcequeue.Resource{Key: key, Slots: slots, Members: members, Needs: needs, Facts: facts}}
	for i := 0; i < held; i++ {
		s.Holders = append(s.Holders, resourcequeue.Entry{})
	}
	return s
}

// Task #24197: a claim of mac-heavy by name that has to wait while a pool box is free is told so; nothing else is.
func TestSteerNamesTheFreeBoxOfThePoolOnlyForAWaitingClaimByName(t *testing.T) {
	all := []resourcequeue.Status{
		st("mac-heavy", 2, 2, nil, nil, map[string]string{"node": "22"}),
		st("epoch-go", 2, 0, nil, nil, map[string]string{"node": "22"}),
		st("mini", 2, 0, nil, nil, map[string]string{"node": "18"}),
		st("cdp-pool", 6, 0, []string{"mac-heavy", "epoch-go", "mini"}, []string{"node>=22"}, nil),
	}
	got := Steer(all, "mac-heavy", "Dev", false, "")
	assert.Contains(t, got, "cdp-pool pool has a free slot on epoch-go")
	assert.NotContains(t, got, "mini", "a box that lacks the pool's needs is not offered")
	assert.Contains(t, got, "coral-board resource claim cdp-pool --wait --run")

	assert.Empty(t, Steer(all, "mac-heavy", "Dev", true, ""), "a granted claim is not steered")
	assert.Empty(t, Steer(all, "mac-heavy", "Dev", false, "hook"), "the hook's own claim is not steered")
	assert.Empty(t, Steer(all, "cdp-pool", "Dev", false, ""), "a claim of the pool is already the right call")
	all[1] = st("epoch-go", 2, 2, nil, nil, map[string]string{"node": "22"})
	assert.Empty(t, Steer(all, "mac-heavy", "Dev", false, ""), "no free capable box: no steer")
}

// Task #28362 (P2A): a drained box is never named as a place to go, by the pool steer or the overflow steer.
func TestSteerNeverNamesADrainedBox(t *testing.T) {
	drained := func(s resourcequeue.Status) resourcequeue.Status { s.Resource.Drained = true; return s }
	all := []resourcequeue.Status{
		st("mac-heavy", 2, 2, nil, nil, nil),
		drained(st("mini", 2, 0, nil, nil, nil)),
		st("cdp-pool", 6, 0, []string{"mac-heavy", "mini"}, nil, nil),
	}
	assert.Empty(t, Steer(all, "mac-heavy", "Dev", false, ""), "the only free box is drained: no steer")
	all[1] = st("mini", 2, 0, nil, nil, nil)
	assert.Contains(t, Steer(all, "mac-heavy", "Dev", false, ""), "free slot on mini", "control: the same box undrained is named")

	over := st("frontier", 1, 0, nil, nil, nil)
	over.Resource.OverflowFor = []string{"epoch-go"}
	waiting := []resourcequeue.Status{st("epoch-go", 1, 1, nil, nil, nil), over}
	assert.Contains(t, Steer(waiting, "epoch-go", "Dev", false, ""), "frontier is free", "control: a free overflow box is named")
	waiting[1].Resource.Drained = true
	assert.Empty(t, Steer(waiting, "epoch-go", "Dev", false, ""), "a drained overflow box is not named")
}

// Task #28362 (P3A): the hook's refusal tells a queued worker that an overflow box is free; the pool steer stays out of it (the hook's own claim is by the pool's own rules).
func TestSteerOnAHookRefusalNamesOnlyTheOverflowBox(t *testing.T) {
	over := st("frontier", 1, 0, nil, nil, nil)
	over.Resource.OverflowFor = []string{"epoch-go"}
	all := []resourcequeue.Status{st("epoch-go", 1, 1, nil, nil, nil), over, st("mini", 1, 0, nil, nil, nil), st("cdp-pool", 2, 0, []string{"epoch-go", "mini"}, nil, nil)}
	got := Steer(all, "epoch-go", "Dev", false, "hook")
	assert.Contains(t, got, "frontier is free")
	assert.NotContains(t, got, "mini", "the pool steer is still off for the hook's own claim")
	assert.Empty(t, Steer(all, "epoch-go", "Dev", true, "hook"), "a granted hook claim says nothing")
}
