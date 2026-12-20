package resources

import (
	"fmt"
	"slices"
	"sort"
	"strings"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Steer is what an agent that claimed a plain resource by name (a pool member such as mac-heavy) is told when it has to wait while another box of a pool it belongs to has a free slot (design note section 5.3,
// task #24197): an instruction that faded in a long run is corrected by Coral, not by a reminder. "" when there is nothing to say: the claim was granted, the hook's own, or no capable box is free. It names
// resources only, never a command. The claim stays in line: this is a steer, not a refusal.
func Steer(all []resourcequeue.Status, resource, agent string, granted bool, via string) string {
	if granted {
		return ""
	}
	if via == "hook" { // the hook's own claim is by the pool's own rules: no pool steer, but a queued worker is told an overflow box is free (task #28362)
		return overflowSteer(all, resource, agent)
	}
	if s := poolSteer(all, resource, agent); s != "" {
		return s
	}
	return overflowSteer(all, resource, agent)
}

// overflowSteer is what a waiting claim is told when a box named as overflow (OverflowFor, #27099) for its resource, or for a pool its resource is in, has a free slot and no line. Coral does not send the run there.
func overflowSteer(all []resourcequeue.Status, resource, agent string) string {
	names := []string{resource}
	for _, p := range all {
		if containsString(p.Resource.Members, resource) {
			names = append(names, p.Resource.Key)
		}
	}
	for _, o := range all {
		free := o.Resource.Slots - len(o.Holders)
		if o.Resource.Key == resource || o.Resource.Drained || free <= 0 || !o.Resource.MayClaim(agent) || len(o.Queue) > 0 || !slices.ContainsFunc(names, func(n string) bool { return containsString(o.Resource.OverflowFor, n) }) {
			continue
		}
		return fmt.Sprintf("Coral: %s has a line, and %s is free (%d of %d slots). Coral does not send your run there: coral-board resource info %s says how to run on it by hand. Your place in %s is kept until you release it.",
			resource, o.Resource.Key, free, o.Resource.Slots, o.Resource.Key, resource)
	}
	return ""
}

func poolSteer(all []resourcequeue.Status, resource, agent string) string {
	by := map[string]resourcequeue.Status{}
	for _, st := range all {
		by[st.Resource.Key] = st
	}
	if self, ok := by[resource]; !ok || len(self.Resource.Members) > 0 {
		return ""
	}
	for _, p := range all {
		if !containsString(p.Resource.Members, resource) || !p.Resource.MayClaim(agent) {
			continue
		}
		var open []string
		for _, m := range p.Resource.Members {
			ms, ok := by[m]
			if !ok || m == resource || ms.Resource.Drained || !ms.Resource.MayClaim(agent) || len(ms.Resource.Members) > 0 || len(ms.Holders) >= ms.Resource.Slots || !resourcequeue.Meets(ms.Resource.Facts, p.Resource.Needs) {
				continue
			}
			open = append(open, m)
		}
		if len(open) == 0 {
			continue
		}
		sort.Strings(open)
		return fmt.Sprintf("Coral: %s has a line, and the %s pool has a free slot on %s. Run through the pool instead, in one command: coral-board resource claim %s --wait --run -- <your command>. Your place in %s is kept until you release it.",
			resource, p.Resource.Key, strings.Join(open, ", "), p.Resource.Key, resource)
	}
	return ""
}

func containsString(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}
