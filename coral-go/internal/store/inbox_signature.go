package store

import "context"

// The sessions file's part of the Inbox's change signatures (task #24634; board.Store.InboxSignatures is the board file's): one short string per kind of
// Needs you list kept here, read once per live-feed build. A kind whose query fails (a table or column an older file lacks) is left out, and the page reads
// that list on its old timer.
var inboxSignatureQueries = []struct{ kind, query string }{
	// Counts and rowids, not MAX of an RFC3339Nano time (it does not sort within a second): a new skill, a decided one (decided_at set) and a link request that ended or
	// was allowed each change a count.
	{"skills", `SELECT (SELECT COUNT(*) || ':' || IFNULL(MAX(rowid), 0) FROM skills WHERE status = 'pending') || ':' || (SELECT COUNT(decided_at) FROM skills)`},
	// The Inbox's recent runs: a new run, one that ended, one opened (seen).
	{"runs", `SELECT (SELECT IFNULL(MAX(id), 0) || ':' || IFNULL(MAX(finished_at), '') || ':' || IFNULL(MAX(seen_at), '') FROM scheduled_runs) || '/' ||
		(SELECT IFNULL(MAX(id), 0) || ':' || IFNULL(MAX(finished_at), '') || ':' || IFNULL(MAX(seen_at), '') FROM workflow_runs)`},
	{"device_keys", `SELECT COUNT(*) || ':' || IFNULL(MAX(changed_at), 0) || ':' || IFNULL(MAX(removed_at), 0) FROM device_keys`},
	{"links", `SELECT COUNT(*) || ':' || IFNULL(MAX(rowid), 0) || ':' || COUNT(ended_at) || ':' || COUNT(allowed_at) FROM cloud_link_request`},
	// A comment the Operator left on a file, waiting for its agent (Waiting on agent's other half).
	{"comments", `SELECT (SELECT IFNULL(MAX(id), 0) FROM artifact_comments) || ':' || (SELECT COUNT(*) FROM artifact_comment_asks)`},
}

// InboxSignatures reads the sessions file's signatures.
func (d *DB) InboxSignatures(ctx context.Context) map[string]string {
	out := make(map[string]string, len(inboxSignatureQueries))
	r := d.Reader()
	for _, q := range inboxSignatureQueries {
		var v string
		if err := r.GetContext(ctx, &v, q.query); err == nil {
			out[q.kind] = v
		}
	}
	return out
}
