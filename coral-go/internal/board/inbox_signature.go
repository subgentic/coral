package board

import "context"

// The Inbox's change signatures (task #24605/#24634, goal #376): one short string per kind of Needs you list this board file holds, read once per live-feed
// build and shared by every connection. The page reads a list again only when its signature moved, so an idle Inbox asks nothing; before, each list was
// read again every 15 to 30 s whatever happened (about 30 requests a minute on a busy Coral).
//
// Each signature is a few indexed or small-table aggregates: a new row moves its MAX(id), a decision or an answer moves a count or a time. What none of them
// sees (a question answered by a plain post that tags the asker, a grant expiring) is caught by the page's own safety read every few minutes.
var inboxSignatureQueries = []struct{ kind, query string }{
	// Questions to the Operator: new asks, closes and reopens, replies, Operator waits made and ended.
	{"asks", `SELECT (SELECT IFNULL(MAX(message_id), 0) FROM board_asks) || ':' || (SELECT IFNULL(MAX(rowid), 0) FROM board_ask_closed) || ':' ||
		(SELECT IFNULL(MAX(rowid), 0) FROM board_ask_reopened) || ':' || (SELECT IFNULL(MAX(rowid), 0) FROM board_replies) || ':' ||
		(SELECT IFNULL(MAX(id), 0) FROM board_waits) || ':' || (SELECT COUNT(*) FROM board_waits WHERE status = 'active')`},
	// Waiting on an agent: an item leaves when the asker posts anything, so any new post (the message id is the rowid: O(1)).
	{"waiting", `SELECT IFNULL(MAX(id), 0) FROM board_messages`},
	{"team_launches", `SELECT COUNT(*) || ':' || IFNULL(MAX(at), '') FROM board_team_child`}, // a seat started a linked team (#27315)
	{"proposals", `SELECT COUNT(*) || ':' || IFNULL(MAX(id), 0) || ':' || IFNULL(MAX(decided_at), '') || ':' || IFNULL(MAX(claimed_at), '') FROM board_proposals`},
	{"grants", `SELECT COUNT(*) || ':' || IFNULL(MAX(rowid), 0) || ':' || IFNULL(MAX(revoked_at), '') FROM member_grant`},
}

// InboxSignatures is the board file's part of the Inbox's change signatures. A kind whose query fails (its table not made yet) is left out: the page then
// reads that list on its own old timer.
func (s *Store) InboxSignatures(ctx context.Context) map[string]string {
	out := make(map[string]string, len(inboxSignatureQueries))
	db := s.reader()
	for _, q := range inboxSignatureQueries {
		var v string
		if err := db.GetContext(ctx, &v, q.query); err == nil {
			out[q.kind] = v
		}
	}
	return out
}

// OnInboxChanged sets what is called after a write that a person's Needs you shows at once (a question asked, an Operator wait registered, a proposal made), so
// the live feed carries the new signatures now instead of at its next tick: a new item shows within about 2 s on every page. fn must return at once and never call
// back into the store; one hook, the last set wins.
func (s *Store) OnInboxChanged(fn func()) {
	if fn == nil {
		s.inboxMoved.Store(nil)
		return
	}
	s.inboxMoved.Store(&fn)
}

func (s *Store) inboxChanged() {
	if fn := s.inboxMoved.Load(); fn != nil {
		(*fn)()
	}
}
