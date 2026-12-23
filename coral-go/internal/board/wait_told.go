package board

// A wait-resolved notice ("[Wait resolved] X posted on Y") already tells an agent that a message has come. The board notifier would then type a second, unread-count nudge for the same message a
// moment later (task #28774, coral-hub 370009 case 1). The route that typed the notice records the message here, and the notifier counts what it covers as told.

func waitToldKey(project, subscriberID string) string { return project + "\x00" + subscriberID }

// NoteWaitTold records that a wait-resolved notice told the subscriber of messages up to id. It only moves forward.
func (s *Store) NoteWaitTold(project, subscriberID string, id int64) {
	if id <= 0 {
		return
	}
	key := waitToldKey(project, subscriberID)
	for {
		old, loaded := s.waitTold.Load(key)
		if !loaded {
			if _, raced := s.waitTold.LoadOrStore(key, id); !raced {
				return
			}
			continue
		}
		if old.(int64) >= id || s.waitTold.CompareAndSwap(key, old, id) {
			return
		}
	}
}

// WaitToldThrough is the newest message a wait-resolved notice told the subscriber of, or 0.
func (s *Store) WaitToldThrough(project, subscriberID string) int64 {
	if v, ok := s.waitTold.Load(waitToldKey(project, subscriberID)); ok {
		return v.(int64)
	}
	return 0
}

// ClearWaitTold forgets a note for id (the notice could not be typed, so the notifier must still tell the agent). A newer note is kept.
func (s *Store) ClearWaitTold(project, subscriberID string, id int64) {
	s.waitTold.CompareAndDelete(waitToldKey(project, subscriberID), id)
}
