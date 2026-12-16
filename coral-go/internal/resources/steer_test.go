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
