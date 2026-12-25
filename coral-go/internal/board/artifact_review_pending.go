package board

import "context"

// PendingReviewRow is one file waiting for the Operator's review: the board it is on, its stored id and when it was sent (RFC 3339, UTC; "" for a file tagged before the time was kept).
// It never leaves this computer as it is: the Hub owner's feed sends a keyed hash and the time (routes/pending_reviews_feed.go, task #29311).
type PendingReviewRow struct {
	Board string `db:"board_id"`
	Hex   string `db:"hex"`
	At    string `db:"at"`
}

// PendingReviewRows are the files that wait on the Operator on any board, oldest sent first, at most limit of them; more says there are others. A file waits when it carries "for review" and
// not "changes requested": an approval, a denial, an ignore and a supersede take "for review" off, and a request for changes keeps it but the file then waits on the agent (artifact_reviews.go).
func (s *Store) PendingReviewRows(ctx context.Context, limit int) (rows []PendingReviewRow, more bool, err error) {
	if limit < 0 {
		limit = 0
	}
	err = s.reader().SelectContext(ctx, &rows, `SELECT t.board_id AS board_id, t.hex AS hex, IFNULL(r.at, '') AS at FROM artifact_tags t
		LEFT JOIN artifact_review_sent r ON r.board_id = t.board_id AND r.hex = t.hex
		WHERE t.tag = ? AND NOT EXISTS (SELECT 1 FROM artifact_tags c WHERE c.board_id = t.board_id AND c.hex = t.hex AND c.tag = ?)
		ORDER BY IFNULL(r.at, ''), t.board_id, t.hex LIMIT ?`, tagForReview, ReviewChangesRequested, limit+1)
	if err != nil {
		return nil, false, err
	}
	if len(rows) > limit {
		rows, more = rows[:limit], true
	}
	return rows, more, nil
}
