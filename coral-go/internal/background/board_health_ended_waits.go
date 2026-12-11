package background

import (
	"context"

	"github.com/subgentic/coral/internal/board"
)

// endWaitsOfEndedSessions cancels an active wait whose own session is over, so "waited 40+ min on YOU" does not stand for it until the record's two hours run out (task #25913). A plain
// `coral-board wait` registers and returns: nothing polls it, the session is all that holds it. The session is over when the waiter's member now runs under another session (a restart is a
// new session name), or is Archived (its session ended and was not started again). Not touched: the person's own (operator) waits; a sleeping agent's wait (held by nothing on purpose,
// a message ends it); a member merely not seen live this scan (a woken sleeper, a failed look), which is not the end of a session.
func (m *BoardHealthMonitor) endWaitsOfEndedSessions(ctx context.Context, project string, bySession map[string]AgentInfo) {
	waits, err := m.store.ListActiveWaits(ctx, project)
	if err != nil || len(waits) == 0 {
		return
	}
	subs, err := m.store.ListSubscribers(ctx, project)
	if err != nil {
		return
	}
	sleeping, _ := m.store.SleepingSubscribers(ctx, project)
	autoAsleep, _ := m.store.AutoAsleepSubscribers(ctx, project)
	archived, _ := m.store.ArchivedSubscribers(ctx, project)
	subOf := map[string]board.Subscriber{}
	for _, sub := range subs {
		subOf[sub.SubscriberID] = sub
	}
	for _, w := range waits {
		sub, ok := subOf[w.SubscriberID]
		if !ok || w.WaitType == board.WaitOperator || w.SessionName == "" || sleeping[w.SubscriberID] || autoAsleep[w.SubscriberID] {
			continue
		}
		_, nowLive := bySession[sub.SessionName]
		replaced := sub.SessionName != "" && sub.SessionName != w.SessionName && nowLive
		if replaced || (archived[w.SubscriberID] && sub.SessionName == w.SessionName) {
			_ = m.store.CancelActiveWait(ctx, project, w.SubscriberID)
		}
	}
}
