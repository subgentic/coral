package board

import "time"

// AbandonedWaitGrace is how long an awake agent's wait may go without one poll before it is taken to be abandoned: the CLI polls every 30 s (60 s at most), so this is several missed polls.
const AbandonedWaitGrace = 3 * time.Minute

// NoteWaitPoll records that the process holding wait id is alive: it registered the wait, or its long-poll just came in (task #25913).
func (s *Store) NoteWaitPoll(id int64) { s.NoteWaitPollAt(id, time.Now()) }

// NoteWaitPollAt is NoteWaitPoll at a given time (a test's).
func (s *Store) NoteWaitPollAt(id int64, at time.Time) { s.waitPolled.Store(id, at) }

// WaitAbandoned reports whether the process that registered wait id has gone: no registration or poll was seen for longer than grace. A wait this server has not seen since it started is
// given the grace from now (the record outlives a restart, the poll does not). Only the roster of an awake agent asks: a sleeping agent's wait is held by nothing on purpose, and a message ends it.
func (s *Store) WaitAbandoned(id int64, grace time.Duration) bool {
	now := time.Now() // the real clock: polls are real events, a check's clock may be a test's
	v, ok := s.waitPolled.Load(id)
	if !ok {
		s.waitPolled.Store(id, now)
		return false
	}
	return now.Sub(v.(time.Time)) > grace
}
