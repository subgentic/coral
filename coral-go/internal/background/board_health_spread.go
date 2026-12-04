package background

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/teamhealth"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// SpreadWaitAfter is how long an agent may wait for one resource while a box that could run its work has a free slot before the check says so (the test-spread design, section 5.3, task #24197).
const SpreadWaitAfter = 2 * time.Minute

// spreadWaitItems is a line for each resource that has an agent waiting SpreadWaitAfter or more while another capable box has a free slot: the machine names and counts only, never a command or an agent's words.
// "Capable" is what the queue itself decides: the pool's needs are met by the box's facts, and a box that is not here is counted only with runner=yes (the shell hook never sends a run elsewhere). A box that is
// unreachable is not known to this check, so a line may name a box that would have refused: it says "free slot", and the Orchestrator looks at the machine.
func spreadWaitItems(all []resourcequeue.Status, now time.Time) []teamhealth.Item {
	by := map[string]resourcequeue.Status{}
	for _, st := range all {
		by[st.Resource.Key] = st
	}
	free := func(k string) bool {
		st, ok := by[k]
		return ok && len(st.Resource.Members) == 0 && st.Resource.Slots > 0 && len(st.Holders) < st.Resource.Slots
	}
	var items []teamhealth.Item
	for _, st := range all {
		waited, n := time.Duration(0), 0
		var needs []string
		hook := false
		for _, e := range st.Queue {
			if e.Enqueued.IsZero() || now.Sub(e.Enqueued) < SpreadWaitAfter {
				continue
			}
			n++
			if d := now.Sub(e.Enqueued); d > waited {
				waited = d
			}
			if needs == nil {
				needs = e.Needs
			}
			hook = hook || e.Via == "hook"
		}
		if n == 0 {
			continue
		}
		// the boxes this resource's waiters could have: the pool's own members, or (a plain resource) the other members of any pool it belongs to
		cands := map[string]bool{}
		for _, m := range st.Resource.Members {
			cands[m] = true
		}
		for _, p := range all {
			for _, m := range p.Resource.Members {
				if m == st.Resource.Key {
					for _, o := range p.Resource.Members {
						if o != st.Resource.Key {
							cands[o] = true
						}
					}
					if needs == nil {
						needs = p.Resource.Needs
					}
				}
			}
		}
		var open []string
		for k := range cands {
			mr, ok := by[k]
			if !ok || !free(k) || !resourcequeue.Meets(mr.Resource.Facts, needs) {
				continue
			}
			if hook && mr.Resource.Where != resourcequeue.WhereHere && mr.Resource.Facts[resourcequeue.RunnerFact] != "yes" {
				continue
			}
			open = append(open, k)
		}
		if len(open) == 0 {
			continue
		}
		sort.Strings(open)
		items = append(items, teamhealth.Item{Rank: 2, Agent: "Board", Age: waited, Key: "spreadwait|" + st.Resource.Key, State: "open",
			Problem: fmt.Sprintf("%d agent(s) have waited up to %d min for %s while %s has a free slot", n, int(waited/time.Minute), st.Resource.Key, strings.Join(open, ", ")),
			Suggest: "send them through the pool: coral-board resource claim <pool> --wait --run -- <command>; coral-board resource route --usual shows where each command lands"})
	}
	return items
}

// spreadWaitItems is the check's line set for the queue the monitor was given; none when there is no queue.
func (m *BoardHealthMonitor) spreadWaitItems(_ context.Context, now time.Time) []teamhealth.Item {
	if m.queue == nil {
		return nil
	}
	return spreadWaitItems(m.queue(), now)
}
