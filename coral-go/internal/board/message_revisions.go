package board

import (
	"sync"
	"time"
)

// Board message revisions (task #25540, sprint D6): a counter per board that moves when a message is posted to it or deleted from it. The live feed
// carries the counters (board_msgs_rev), so an agent page's Board panel reads the board when its counter moved instead of every 3 s. Like the artifact
// revisions they are freshness hints, not stored state: a new store starts from a new epoch, so a page never mistakes an old number for a current one.
type messageRevisions struct {
	mu     sync.Mutex
	epoch  uint64
	boards map[string]uint64
	onMove func() // told after a counter moved, outside the lock (see OnMessagesChanged)
}

func (r *messageRevisions) init() {
	if r.boards != nil {
		return
	}
	r.epoch = uint64(time.Now().UnixMicro())
	r.boards = make(map[string]uint64)
}

// OnMessagesChanged sets what is called after a board's message counter moves, so the live feed carries it now instead of at its next tick.
// fn must return at once and never call back into the store; one hook, the last set wins.
func (s *Store) OnMessagesChanged(fn func()) {
	r := &s.messagesRevision
	r.mu.Lock()
	r.onMove = fn
	r.mu.Unlock()
}

// MessagesRevision is a board's current message counter; a board read for the first time gets one, so the feed carries it from then on.
// A reader takes it BEFORE reading the messages: a post during the read leaves the answer older than the counter the feed then sends.
func (s *Store) MessagesRevision(project string) uint64 {
	r := &s.messagesRevision
	r.mu.Lock()
	defer r.mu.Unlock()
	r.init()
	if n, ok := r.boards[project]; ok {
		return n
	}
	r.boards[project] = r.epoch
	return r.epoch
}

// NoteMessagesChanged follows a committed write that adds messages to a board or removes them from it.
func (s *Store) NoteMessagesChanged(project string) {
	if project == "" {
		return
	}
	r := &s.messagesRevision
	r.mu.Lock()
	r.init()
	n, ok := r.boards[project]
	if !ok {
		n = r.epoch
	}
	r.boards[project] = n + 1
	fn := r.onMove
	r.mu.Unlock()
	if fn != nil {
		fn()
	}
}

// MessageRevisions snapshots the counters of the boards read or written since the store opened.
func (s *Store) MessageRevisions() map[string]uint64 {
	r := &s.messagesRevision
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.boards))
	for b, n := range r.boards {
		out[b] = n
	}
	return out
}
