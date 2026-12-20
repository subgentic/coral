package background

import (
	"context"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/teamhealth"
	"github.com/subgentic/coral/internal/timefmt"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// ScheduledWaitInfo describes a future one-time reminder / scheduled wakeup for an agent (#28383).
// No reminder text or instruction is carried here.
type ScheduledWaitInfo struct {
	Project   string    // board name ("" when unbound to a board)
	SessionID string    // target session id (ChiefCheck.TargetSession)
	Until     time.Time // UTC time when the one-time wait/reminder fires
}

// ScheduledWaitsFromStore reads active, unpaused, future one-time agent reminders from the
// schedule store (#28383). Recurring reminders (daily, weekdays, weekly, interval, cron) and
// Chief's own checks are intentionally excluded so they can never suppress stale alerts forever.
func ScheduledWaitsFromStore(ss *store.ScheduleStore) func(ctx context.Context, now time.Time) []ScheduledWaitInfo {
	if ss == nil {
		return nil
	}
	return func(ctx context.Context, now time.Time) []ScheduledWaitInfo {
		checks, err := ss.ChiefChecks(ctx)
		if err != nil || len(checks) == 0 {
			return nil
		}
		var out []ScheduledWaitInfo
		for _, c := range checks {
			if !c.Enabled || c.Deleted || c.Paused || !c.IsReminder() || c.ScheduleKind != "once" {
				continue
			}
			if c.Timezone == "" || c.Timezone == "Local" || c.TargetSession == "" {
				continue
			}
			loc, err := time.LoadLocation(c.Timezone)
			if err != nil {
				continue
			}
			at, err := time.ParseInLocation("2006-01-02T15:04", c.At, loc)
			if err != nil || !at.After(now) {
				continue
			}
			out = append(out, ScheduledWaitInfo{
				Project:   c.TargetBoard,
				SessionID: c.TargetSession,
				Until:     at.UTC(),
			})
		}
		return out
	}
}

// SetResourceQueue gives the check the resource lines (the mac-heavy queue, #13613): an agent in line for a resource that waits on the one ahead of it is in a queue, not waiting on a person (#13707).
func (m *BoardHealthMonitor) SetResourceQueue(q *resourcequeue.Queue) {
	if q == nil {
		m.queue = nil
		return
	}
	m.queue = q.All
}

// SetScheduledWaits gives the health monitor a source of future one-time scheduled waits (#28383).
func (m *BoardHealthMonitor) SetScheduledWaits(fn func(ctx context.Context, now time.Time) []ScheduledWaitInfo) {
	m.schedWaits = fn
}

// SetResourceQueue gives the stale-reminder nudger visibility into live resource holds and queue waits (#28383).
func (h *HealthNudges) SetResourceQueue(q *resourcequeue.Queue) {
	if q == nil {
		h.queue = nil
		return
	}
	h.queue = q.All
}

// SetScheduledWaits gives the stale-reminder nudger visibility into future one-time scheduled waits (#28383).
func (h *HealthNudges) SetScheduledWaits(fn func(ctx context.Context, now time.Time) []ScheduledWaitInfo) {
	h.schedWaits = fn
}

// inQueueWait says whether w is a wait in a resource line: its waiter is waiting in some line, and the party it waits on holds a slot of that resource or is in that line ahead of the waiter. Such a wait is
// answered by the line moving, so the check does not list it, flag it as slow or tell the party ahead that anyone waits on it ("Frontend Dev has waited 10 min on QA Reviewer 2" when Frontend Dev was
// only behind them in the mac-heavy line). It is still a waiting agent in the counts.
func (m *BoardHealthMonitor) inQueueWait(w board.RegisteredWait, target waitTarget) bool {
	if m.queue == nil || target.sub == nil {
		return false
	}
	for _, st := range m.queue() {
		place := -1
		for i, e := range st.Queue {
			if board.SameIdentity(e.Agent, w.SubscriberID) {
				place = i
			}
		}
		if place < 0 {
			continue
		}
		for _, h := range st.Holders {
			if board.SameIdentity(h.Agent, target.sub.SubscriberID) {
				return true
			}
		}
		for _, e := range st.Queue[:place] {
			if board.SameIdentity(e.Agent, target.sub.SubscriberID) {
				return true
			}
		}
	}
	return false
}

// claimWords are the words of a wait's reason by which an agent names the claim command itself.
var claimWords = regexp.MustCompile(`(?i)resource claim|claim --wait|claim --run`)

// saysQueued says whether a wait's reason names a resource line (by its name, as the resources are defined) or the claim command: a plain word like "queue" or "slot" in a wait on a person is not enough.
func saysQueued(reason string, resources []string) bool {
	if claimWords.MatchString(reason) {
		return true
	}
	low := strings.ToLower(reason)
	for _, r := range resources {
		if r != "" && strings.Contains(low, strings.ToLower(r)) {
			return true
		}
	}
	return false
}

// thinksItIsQueued says whether w is a wait of an agent that says its run is queued on a resource while it is in no line and holds no slot (task #24452: a refused or lost claim left two agents waiting 10 to 30
// minutes, and the check named another agent as the one waited on). The check says so, rather than naming anybody. Without the resource lines it cannot tell, so it says nothing.
func (m *BoardHealthMonitor) thinksItIsQueued(w board.RegisteredWait) bool {
	if m.queue == nil || w.Reason == "" {
		return false
	}
	lines := m.queue()
	names := make([]string, 0, len(lines))
	for _, st := range lines {
		names = append(names, st.Resource.Key)
	}
	if !saysQueued(w.Reason, names) {
		return false
	}
	for _, st := range lines {
		for _, e := range st.Queue {
			if board.SameIdentity(e.Agent, w.SubscriberID) {
				return false
			}
		}
		for _, h := range st.Holders {
			if board.SameIdentity(h.Agent, w.SubscriberID) {
				return false
			}
		}
	}
	return true
}

// resourceWaitSnapshot captures each board subscriber's live resource holds, active resource queue
// waits, and active one-time scheduled waits at a single point in time (#28383).
type resourceWaitSnapshot struct {
	holdsBySub      map[string][]teamhealth.ResourceHold
	waitsBySub      map[string][]teamhealth.ResourceWait
	scheduledBySub  map[string]time.Time
	scheduledByTask map[int64]time.Time
	holds           []teamhealth.ResourceHold
	waits           []teamhealth.ResourceWait
	scheduled       []teamhealth.ScheduledWait
}

func resSubKey(agent string) string { return strings.ToLower(strings.TrimSpace(agent)) }

func (s *resourceWaitSnapshot) hasHold(agent string) bool {
	return s != nil && len(s.holdsBySub[resSubKey(agent)]) > 0
}

func (s *resourceWaitSnapshot) hasQueueWait(agent string) bool {
	return s != nil && len(s.waitsBySub[resSubKey(agent)]) > 0
}

func (s *resourceWaitSnapshot) hasScheduledWait(agent string) bool {
	if s == nil {
		return false
	}
	_, ok := s.scheduledBySub[resSubKey(agent)]
	return ok
}

func (s *resourceWaitSnapshot) hasTaskScheduledWait(taskID int64) bool {
	if s == nil {
		return false
	}
	_, ok := s.scheduledByTask[taskID]
	return ok
}

// activeForAgent reports whether agent currently holds a live resource slot, is actively queued on
// a resource, or has an active future one-time scheduled wait.
func (s *resourceWaitSnapshot) activeForAgent(agent string) bool {
	return s.hasHold(agent) || s.hasQueueWait(agent) || s.hasScheduledWait(agent)
}

// activeForTask reports whether the task or its owner has a live resource hold, active resource
// queue wait, or active future one-time scheduled wait / task reminder.
func (s *resourceWaitSnapshot) activeForTask(agent string, taskID int64) bool {
	return s.activeForAgent(agent) || s.hasTaskScheduledWait(taskID)
}

func (s *resourceWaitSnapshot) populateRoster(r *teamhealth.Roster) {
	if s == nil || r == nil {
		return
	}
	r.ResourceHolds = append(r.ResourceHolds, s.holds...)
	r.ResourceWaits = append(r.ResourceWaits, s.waits...)
	r.ScheduledWaits = append(r.ScheduledWaits, s.scheduled...)
}

func resourceEntryMatchesSub(project string, e resourcequeue.Entry, sub board.Subscriber, sessionID string) bool {
	if e.Project != "" && !strings.EqualFold(strings.TrimSpace(e.Project), strings.TrimSpace(project)) {
		return false
	}
	if e.Session != "" && (sub.SessionName != "" || sessionID != "") {
		return e.Session == sub.SessionName || (sessionID != "" && e.Session == sessionID)
	}
	return board.SameIdentity(e.Agent, sub.SubscriberID)
}

func taskFutureReminder(t board.Task, now time.Time) (time.Time, bool) {
	if t.RemindAt == nil || strings.TrimSpace(*t.RemindAt) == "" {
		return time.Time{}, false
	}
	at, ok := timefmt.Parse(*t.RemindAt)
	if !ok || !at.After(now) {
		return time.Time{}, false
	}
	return at.UTC(), true
}

// collectResourceAndScheduledState builds a point-in-time snapshot of live resource holds, active
// resource queue waits, and future one-time scheduled waits for a board's subscribers and tasks (#28383).
// Expired resource leases, away/abandoned queue places, past reminders, and other boards' claims are excluded.
func collectResourceAndScheduledState(
	ctx context.Context,
	project string,
	subs []board.Subscriber,
	bySession map[string]AgentInfo,
	tasks []board.Task,
	queueFn func() []resourcequeue.Status,
	schedFn func(ctx context.Context, now time.Time) []ScheduledWaitInfo,
	now time.Time,
) *resourceWaitSnapshot {
	snap := &resourceWaitSnapshot{
		holdsBySub:      map[string][]teamhealth.ResourceHold{},
		waitsBySub:      map[string][]teamhealth.ResourceWait{},
		scheduledBySub:  map[string]time.Time{},
		scheduledByTask: map[int64]time.Time{},
	}
	subSessionID := make([]string, len(subs))
	for i, sub := range subs {
		if a, live := bySession[sub.SessionName]; live && a.SessionID != "" {
			subSessionID[i] = a.SessionID
		} else if sub.SessionName != "" {
			subSessionID[i] = naming.SessionIDFromName(sub.SessionName)
		}
	}
	recordScheduled := func(subID string, at time.Time) {
		key := resSubKey(subID)
		if cur, ok := snap.scheduledBySub[key]; !ok || at.Before(cur) {
			snap.scheduledBySub[key] = at
		}
	}
	if queueFn != nil {
		seenHold := map[string]bool{}
		seenWait := map[string]bool{}
		for _, st := range queueFn() {
			for _, h := range st.Holders {
				if h.Resource != "" && h.Resource != st.Resource.Key {
					continue // pool hold mirrored on its granted member: report once under the claimed resource
				}
				if !h.Lease.IsZero() && !h.Lease.After(now) {
					continue // expired hold: never suppress alerts
				}
				var age time.Duration
				if !h.Granted.IsZero() && now.After(h.Granted) {
					age = now.Sub(h.Granted)
				}
				for i, sub := range subs {
					if !resourceEntryMatchesSub(project, h, sub, subSessionID[i]) {
						continue
					}
					key := resSubKey(sub.SubscriberID)
					dedup := key + "|" + st.Resource.Key + "|" + h.Member
					if seenHold[dedup] {
						continue
					}
					seenHold[dedup] = true
					rh := teamhealth.ResourceHold{
						Agent:    teamhealth.Name(sub.SubscriberID),
						Resource: teamhealth.Name(st.Resource.Key),
						Member:   teamhealth.Name(h.Member),
						Age:      age,
					}
					snap.holdsBySub[key] = append(snap.holdsBySub[key], rh)
					snap.holds = append(snap.holds, rh)
				}
			}
			for idx, e := range st.Queue {
				if e.Resource != "" && e.Resource != st.Resource.Key {
					continue
				}
				if !e.Away.IsZero() {
					continue // away / abandoned spot: never suppress alerts
				}
				place := e.Place
				if place <= 0 {
					place = idx + 1
				}
				var age time.Duration
				if !e.Enqueued.IsZero() && now.After(e.Enqueued) {
					age = now.Sub(e.Enqueued)
				}
				for i, sub := range subs {
					if !resourceEntryMatchesSub(project, e, sub, subSessionID[i]) {
						continue
					}
					key := resSubKey(sub.SubscriberID)
					dedup := key + "|" + st.Resource.Key
					if seenWait[dedup] {
						continue
					}
					seenWait[dedup] = true
					rw := teamhealth.ResourceWait{
						Agent:    teamhealth.Name(sub.SubscriberID),
						Resource: teamhealth.Name(st.Resource.Key),
						Place:    place,
						Age:      age,
					}
					snap.waitsBySub[key] = append(snap.waitsBySub[key], rw)
					snap.waits = append(snap.waits, rw)
				}
			}
		}
	}
	if schedFn != nil {
		for _, sw := range schedFn(ctx, now) {
			if sw.Until.IsZero() || !sw.Until.After(now) || sw.SessionID == "" {
				continue
			}
			if sw.Project != "" && !strings.EqualFold(strings.TrimSpace(sw.Project), strings.TrimSpace(project)) {
				continue
			}
			for i, sub := range subs {
				if sw.SessionID == subSessionID[i] || (sub.SessionName != "" && sw.SessionID == sub.SessionName) {
					recordScheduled(sub.SubscriberID, sw.Until.UTC())
				}
			}
		}
	}
	for _, t := range tasks {
		at, ok := taskFutureReminder(t, now)
		if !ok {
			continue
		}
		snap.scheduledByTask[t.ID] = at
		if t.Status == "in_progress" && t.AssignedTo != nil && *t.AssignedTo != "" {
			recordScheduled(*t.AssignedTo, at)
		}
	}
	if len(snap.scheduledBySub) > 0 {
		subNames := map[string]string{}
		for _, sub := range subs {
			subNames[resSubKey(sub.SubscriberID)] = sub.SubscriberID
		}
		keys := make([]string, 0, len(snap.scheduledBySub))
		for k := range snap.scheduledBySub {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			name := subNames[k]
			if name == "" {
				name = k
			}
			snap.scheduled = append(snap.scheduled, teamhealth.ScheduledWait{
				Agent: teamhealth.Name(name),
				Until: snap.scheduledBySub[k],
			})
		}
	}
	return snap
}
