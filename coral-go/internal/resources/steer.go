package resources

import (
	"fmt"
	"sort"
	"strings"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Steer is what an agent that claimed a plain resource by name (a pool member such as mac-heavy) is told when it has to wait while another box of a pool it belongs to has a free slot (design note section 5.3,
// task #24197): an instruction that faded in a long run is corrected by Coral, not by a reminder. "" when there is nothing to say: the claim was granted, the hook's own, or no capable box is free. It names
// resources only, never a command. The claim stays in line: this is a steer, not a refusal.
func Steer(all []resourcequeue.Status, resource string, granted bool, via string) string {
	if granted || via == "hook" {
		return ""
	}
	by := map[string]resourcequeue.Status{}
	for _, st := range all {
		by[st.Resource.Key] = st
	}
	if self, ok := by[resource]; !ok || len(self.Resource.Members) > 0 {
		return ""
	}
	for _, p := range all {
		if !containsString(p.Resource.Members, resource) {
			continue
		}
		var open []string
		for _, m := range p.Resource.Members {
			ms, ok := by[m]
			if !ok || m == resource || len(ms.Resource.Members) > 0 || len(ms.Holders) >= ms.Resource.Slots || !resourcequeue.Meets(ms.Resource.Facts, p.Resource.Needs) {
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
