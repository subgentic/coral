package background

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/subgentic/coral/internal/teamhealth"
)

// OrphanReport is one CPU-bound process on a pool machine that has run for an hour or more and that no active claim there could own (task #26883: eight raw busy loops spun on mac-heavy for 4.7 days and skewed
// every flake count taken meanwhile). Program is the command's name only, never its arguments.
type OrphanReport struct {
	Machine string
	PID     int
	Age     time.Duration
	CPU     float64
	Program string
}

// SetOrphanSource gives the check the machines' orphan reports (the server's resource stats and queue); nil: none.
func (m *BoardHealthMonitor) SetOrphanSource(f func() []OrphanReport) { m.orphans = f }

// orphanItems is one line for each machine with orphans: the machine, how many, the oldest, and what to do. It only reports; Coral never stops a process. The key is the machine and the state the set of
// pids, so an acknowledged machine comes back when a new process joins and stays off while the same ones remain.
func orphanItems(reports []OrphanReport) []teamhealth.Item {
	by := map[string][]OrphanReport{}
	for _, r := range reports {
		by[r.Machine] = append(by[r.Machine], r)
	}
	machines := make([]string, 0, len(by))
	for k := range by {
		machines = append(machines, k)
	}
	sort.Strings(machines)
	var items []teamhealth.Item
	for _, machine := range machines {
		rs := by[machine]
		sort.Slice(rs, func(i, j int) bool { return rs[i].PID < rs[j].PID })
		oldest, state := rs[0], ""
		for _, r := range rs {
			if r.Age > oldest.Age {
				oldest = r
			}
			state += fmt.Sprintf("%d,", r.PID)
		}
		items = append(items, teamhealth.Item{
			Rank:     3,
			Age:      oldest.Age,
			Problem:  fmt.Sprintf("%s has %s running 1 h or more at 80%% of a core or more that no active claim could own; the oldest is %s (pid %d), %s old", machine, teamhealthPlural(len(rs), "process", "processes"), oldest.Program, oldest.PID, oldest.Age.Round(time.Minute)),
			Evidence: "they skew every run on that machine",
			Suggest:  "look with coral-board resource info " + machine + ", then have their owner stop them by pid (Coral stops nothing)",
			Key:      "orphan|" + machine,
			State:    state,
		})
	}
	return items
}

func (m *BoardHealthMonitor) orphanItems(_ context.Context) []teamhealth.Item {
	if m.orphans == nil {
		return nil
	}
	return orphanItems(m.orphans())
}
