package board

import (
	"context"
	"sort"
	"strings"
)

// LoadBreakdown is every open task of one agent by what it is doing to the agent (task #29399, coral-hub #378794): only Ready consumes the assignment limit. The rest is work that is set aside, held back or
// already running, and must never refuse an urgent assignment.
type LoadBreakdown struct {
	Ready      int `json:"ready"`       // pending, nothing holds it back: claimable now
	Scheduled  int `json:"scheduled"`   // parked until a time still to come
	Backlog    int `json:"backlog"`     // task add --later: the agent's own later work
	Parked     int `json:"parked"`      // parked with no end (waiting on something outside the agent's hands)
	Blocked    int `json:"blocked"`     // an explicit --after dependency is not done yet
	Waiting    int `json:"waiting"`     // pending, and the owner registered a wait on it (task wait-on)
	InProgress int `json:"in_progress"` // the active task (a parked one is counted as parked)
	Review     int `json:"review"`      // in review
	GoalHeld   int `json:"goal_held"`   // held by a goal that is only proposed
}

// Total is every open task counted.
func (b LoadBreakdown) Total() int {
	return b.Ready + b.Scheduled + b.Backlog + b.Parked + b.Blocked + b.Waiting + b.InProgress + b.Review + b.GoalHeld
}

// Add counts one task by the first of these that fits it: held by a goal, backlog, scheduled, parked, blocked, in review, waiting on a registered wait, in progress, ready.
func (b *LoadBreakdown) Add(t OwnedTask) {
	switch {
	case t.GoalHeld:
		b.GoalHeld++
	case t.Backlog:
		b.Backlog++
	case t.Scheduled:
		b.Scheduled++
	case t.Parked:
		b.Parked++
	case t.Status == "blocked":
		b.Blocked++
	case t.Status == "review" || t.Status == "review_pending":
		b.Review++
	case t.Status == "in_progress":
		b.InProgress++
	case t.Status == "pending" && t.Waits:
		b.Waiting++
	case t.Status == "pending":
		b.Ready++
	}
}

// AgentLoad is how loaded one agent of a team is, for the assignment limit (#14862): the tasks waiting for it (Waiting: the ready ones only, the number the limit is held against), the full Breakdown, whether it is awake and its role.
type AgentLoad struct {
	Name      string        `json:"name"`
	Role      string        `json:"role,omitempty"`
	Waiting   int           `json:"waiting"` // = Breakdown.Ready
	Breakdown LoadBreakdown `json:"breakdown"`
	Awake     bool          `json:"awake"`
}

// AgentLoads lists the team's agents (a member with a session of its own that is still on the board) by load: fewest waiting first, awake before asleep, then by name. It is the answer to "who else could take this".
func (s *Store) AgentLoads(ctx context.Context, project string) ([]AgentLoad, error) {
	subs, err := s.ListSubscribers(ctx, project)
	if err != nil {
		return nil, err
	}
	tasks, err := s.OwnedOpenTasks(ctx, project)
	if err != nil {
		return nil, err
	}
	asleep, _ := s.SleepingSubscribers(ctx, project)
	auto, _ := s.AutoAsleepSubscribers(ctx, project)
	var out []AgentLoad
	for _, sub := range subs {
		if sub.IsActive == 0 || strings.TrimSpace(sub.SessionName) == "" || strings.EqualFold(sub.SubscriberID, OperatorName) {
			continue
		}
		var bd LoadBreakdown
		for _, t := range tasks {
			if SameIdentity(t.AssignedTo, sub.SubscriberID) {
				bd.Add(t)
			}
		}
		out = append(out, AgentLoad{Name: sub.SubscriberID, Role: strings.TrimSpace(sub.JobTitle), Waiting: bd.Ready, Breakdown: bd, Awake: !asleep[sub.SubscriberID] && !auto[sub.SubscriberID]})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Waiting != out[j].Waiting {
			return out[i].Waiting < out[j].Waiting
		}
		if out[i].Awake != out[j].Awake {
			return out[i].Awake
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}
