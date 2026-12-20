package background

import (
	"context"
	"sync"
	"time"
)

// DefaultBurstCoalesceWindow is how long an ordinary board post waits for companion
// posts before delivering a wakeup nudge, so multi-agent bursts arrive as one wakeup
// (task #28337). Hard-capped at DefaultBurstCoalesceCap from the first post in the burst.
const (
	DefaultBurstCoalesceWindow = 5 * time.Second
	DefaultBurstCoalesceCap    = 10 * time.Second
)

type burstTimer interface {
	Stop() bool
}

type burstPending struct {
	project  string
	firstAt  time.Time
	dueAt    time.Time
	latestID int64
	ready    bool
	timer    burstTimer
}

type burstCoalescer struct {
	mu        sync.Mutex
	pending   map[string]*burstPending               // session_name -> pending ordinary burst
	afterFunc func(time.Duration, func()) burstTimer // nil uses time.AfterFunc
}

// SetBurstCoalesce configures the sliding burst-coalescing window and hard cap for
// ordinary board posts (task #28337). Zero disables burst coalescing. Set before Run.
func (n *BoardNotifier) SetBurstCoalesce(window, hardCap time.Duration) {
	n.burstWindow = window
	n.burstCap = hardCap
}

// isBurstUrgent reports whether the subscriber's unread messages include an urgent
// notice that must never be delayed by burst coalescing: Operator posts (including
// --ask answers), @Operator/--ask posts, Coral Health Monitor alerts, or cross-team
// messages. Any store error fails open (returns true) so nudges are never swallowed.
func (n *BoardNotifier) isBurstUrgent(ctx context.Context, project, subscriberID string, healthOnly bool) bool {
	if healthOnly {
		return true
	}
	if op, err := n.boardStore.HasUnreadOperatorMessage(ctx, project, subscriberID); err != nil || op {
		return true
	}
	if ask, err := n.boardStore.HasUnreadAskOrOperatorMention(ctx, project, subscriberID); err != nil || ask {
		return true
	}
	if health, err := n.boardStore.HasUnreadHealthMessage(ctx, project, subscriberID); err != nil || health {
		return true
	}
	if cross, err := n.boardStore.HasUnreadCrossTeamMessage(ctx, project, subscriberID); err != nil || cross {
		return true
	}
	return false
}

// deferBurst holds an ordinary wakeup nudge for sessName inside the sliding burstWindow
// (up to burstCap from the first post in the burst). It returns true if delivery is
// deferred, or false when the burst window/cap has elapsed and the nudge should go now.
func (n *BoardNotifier) deferBurst(project, sessName string, latestID int64) bool {
	n.burst.mu.Lock()
	defer n.burst.mu.Unlock()
	now := n.now()
	bp, ok := n.burst.pending[sessName]
	if !ok {
		dueAt := now.Add(n.burstWindow)
		if n.burstCap > 0 {
			if capAt := now.Add(n.burstCap); dueAt.After(capAt) {
				dueAt = capAt
			}
		}
		bp = &burstPending{
			project:  project,
			firstAt:  now,
			dueAt:    dueAt,
			latestID: latestID,
		}
		if n.burst.pending == nil {
			n.burst.pending = map[string]*burstPending{}
		}
		n.burst.pending[sessName] = bp
		n.armBurstTimerLocked(sessName, bp, dueAt.Sub(now))
		n.logger.Debug("deferring ordinary nudge for burst coalescing", "session", sessName, "project", project, "wait", dueAt.Sub(now))
		return true
	}
	if bp.ready || !now.Before(bp.dueAt) {
		if bp.timer != nil {
			bp.timer.Stop()
		}
		delete(n.burst.pending, sessName)
		return false
	}
	// A new ordinary post arrived during the window: slide dueAt forward, bounded by hard cap.
	if latestID > bp.latestID {
		bp.latestID = latestID
		newDue := now.Add(n.burstWindow)
		if n.burstCap > 0 {
			if capAt := bp.firstAt.Add(n.burstCap); newDue.After(capAt) {
				newDue = capAt
			}
		}
		if !now.Before(newDue) {
			if bp.timer != nil {
				bp.timer.Stop()
			}
			delete(n.burst.pending, sessName)
			return false
		}
		if !newDue.Equal(bp.dueAt) {
			bp.dueAt = newDue
			n.armBurstTimerLocked(sessName, bp, newDue.Sub(now))
		}
	}
	return true
}

func (n *BoardNotifier) armBurstTimerLocked(sessName string, bp *burstPending, wait time.Duration) {
	if bp.timer != nil {
		bp.timer.Stop()
	}
	if wait <= 0 {
		wait = time.Millisecond
	}
	fn := func() { n.onBurstTimer(sessName, bp) }
	if n.burst.afterFunc != nil {
		bp.timer = n.burst.afterFunc(wait, fn)
		return
	}
	bp.timer = time.AfterFunc(wait, fn)
}

func (n *BoardNotifier) onBurstTimer(sessName string, bp *burstPending) {
	n.burst.mu.Lock()
	cur, ok := n.burst.pending[sessName]
	if !ok || cur != bp {
		n.burst.mu.Unlock()
		return
	}
	if rem := bp.dueAt.Sub(n.now()); rem > 0 {
		n.armBurstTimerLocked(sessName, bp, rem)
		n.burst.mu.Unlock()
		return
	}
	bp.ready = true
	project := bp.project
	n.burst.mu.Unlock()
	n.NotifyBoard(project)
}

func (n *BoardNotifier) clearBurst(sessName string) {
	n.burst.mu.Lock()
	if bp, ok := n.burst.pending[sessName]; ok {
		if bp.timer != nil {
			bp.timer.Stop()
		}
		delete(n.burst.pending, sessName)
	}
	n.burst.mu.Unlock()
}

func (n *BoardNotifier) stopBurstTimers() {
	n.burst.mu.Lock()
	for sessName, bp := range n.burst.pending {
		if bp.timer != nil {
			bp.timer.Stop()
		}
		delete(n.burst.pending, sessName)
	}
	n.burst.mu.Unlock()
}
