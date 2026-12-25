package routes

import (
	"sync"
	"time"
)

// wsKickCoalesce is how long a /ws/coral connection waits after a kick before
// rebuilding, so a burst of state changes (Sleep All over many agents, a team
// wake) costs one build instead of one per change. Connections that are kicked
// together still share that build through wsTickCache.
var wsKickCoalesce = 50 * time.Millisecond

// wsKickMaxGap caps the gap a paced kick waits after a rebuild (see wsTickCache.gapUntil): a rebuild that took longer still leaves a paced change on the feed within this.
const wsKickMaxGap = 2 * time.Second

// wsBadgeCoalesce is how long a connection waits after a board post before it sends the message counters, so a burst of posts costs one small frame (#29007).
var wsBadgeCoalesce = 100 * time.Millisecond

// wsKicker wakes every /ws/coral connection after a state change, so the feed
// does not lag the session list by up to a poll interval. Each subscriber has a
// one-slot channel: kicks that arrive while one is pending collapse into it.
// There are three kinds of kick (#29007):
//   - kickWS: urgent. A question, a permission request, an answer, a lifecycle change. The rebuild is due within wsKickCoalesce, whatever the last rebuild cost.
//   - kickWSPaced: an ordinary change (an artifact, a review marker). The rebuild waits until a gap as long as the previous rebuild took has passed since it ended, so a stream of
//     changes never uses more than half a core. An urgent kick during the wait ends it.
//   - kickWSBadges: a board post. Only the message counters are refreshed and sent; no row is rebuilt.
type wsKicker struct {
	mu   sync.Mutex
	subs map[*wsKickSub]struct{}
}

// wsKickSub is one connection's kicks: full for a rebuild, badge for a counters-only frame.
type wsKickSub struct {
	full   chan struct{}
	badge  chan struct{}
	urgent bool // an urgent kick arrived since the connection last took it; guarded by wsKicker.mu
}

func (k *wsKicker) subscribeKinds() (*wsKickSub, func()) {
	sub := &wsKickSub{full: make(chan struct{}, 1), badge: make(chan struct{}, 1)}
	k.mu.Lock()
	if k.subs == nil {
		k.subs = make(map[*wsKickSub]struct{})
	}
	k.subs[sub] = struct{}{}
	k.mu.Unlock()
	return sub, func() {
		k.mu.Lock()
		delete(k.subs, sub)
		k.mu.Unlock()
	}
}

// subscribe is the rebuild channel alone: every urgent and paced kick arrives on it.
func (k *wsKicker) subscribe() (<-chan struct{}, func()) {
	sub, cancel := k.subscribeKinds()
	return sub.full, cancel
}

// takeUrgent reports whether an urgent kick arrived since the last call, and forgets it.
func (k *wsKicker) takeUrgent(sub *wsKickSub) bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	u := sub.urgent
	sub.urgent = false
	return u
}

func (k *wsKicker) kick(urgent bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	for sub := range k.subs {
		if urgent {
			sub.urgent = true
		}
		select {
		case sub.full <- struct{}{}:
		default: // a kick is already pending for this connection
		}
	}
}

func (k *wsKicker) kickBadges() {
	k.mu.Lock()
	defer k.mu.Unlock()
	for sub := range k.subs {
		select {
		case sub.badge <- struct{}{}:
		default:
		}
	}
}

// kickWS asks every /ws/coral connection (dashboards and hub feeds) for a
// prompt rebuild and coral_diff after a state change: sleep, wake, archive,
// unarchive, restart, kill, launch, a question or a permission request. The shared local part is marked stale first,
// so the rebuild cannot reuse a list taken before the change. It never blocks, and it never waits for the gap after a rebuild.
func (h *SessionsHandler) kickWS() {
	h.wsList.mu.Lock()
	h.wsList.kickGen++
	h.wsList.mu.Unlock()
	h.wsKick.kick(true)
}

// kickWSPaced is kickWS for an ordinary change that may wait: the rebuild starts once a gap as long as the last rebuild took has passed (#29007).
func (h *SessionsHandler) kickWSPaced() {
	h.wsList.mu.Lock()
	h.wsList.kickGen++
	h.wsList.mu.Unlock()
	h.wsKick.kick(false)
}

// pacedKickWait is how long a paced kick waits before its rebuild: what is left of the gap after the last rebuild, and never less than the coalescing window.
func (h *SessionsHandler) pacedKickWait() time.Duration {
	return max(wsKickCoalesce, h.wsList.pacedGap())
}

// kickWSBadges is for a board post: the message counters move on the feed within wsBadgeCoalesce and no row of the list is rebuilt (#29007).
func (h *SessionsHandler) kickWSBadges() {
	h.wsKick.kickBadges()
}
