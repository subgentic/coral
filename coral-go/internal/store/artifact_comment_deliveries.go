package store

import (
	"context"
	"strings"
	"time"
)

// ArtifactCommentDelivery is an observed delivery of this comment, never a
// thread's inferred status. Session and message identifiers stay on the server.
type ArtifactCommentDelivery struct {
	CommentID    int64  `db:"comment_id" json:"-"`
	RootID       int64  `db:"root_id" json:"-"`
	ArtifactID   string `db:"artifact_id" json:"-"`
	AgentSession string `db:"agent_session" json:"-"`
	Agent        string `db:"agent" json:"agent,omitempty"`
	Board        string `db:"board" json:"-"`
	MessageID    int64  `db:"message_id" json:"-"`
	Queued       bool   `db:"queued" json:"queued,omitempty"`
	ReadAt       string `db:"read_at" json:"read_at,omitempty"`
	Reason       string `db:"reason" json:"reason,omitempty"`
}

func (s *SessionStore) RecordCommentDelivery(ctx context.Context, d ArtifactCommentDelivery) error {
	if d.Agent != "" {
		// A later explicit Send replaces the earlier fact that nothing was sent.
		if _, err := s.db.ExecContext(ctx, `DELETE FROM artifact_comment_deliveries WHERE comment_id=? AND agent_session='' AND agent=''`, d.CommentID); err != nil {
			return err
		}
	}

	_, err := s.db.ExecContext(ctx, `INSERT INTO artifact_comment_deliveries
 (comment_id, root_id, artifact_id, agent_session, agent, board, message_id, queued, reason)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(comment_id, agent_session) DO UPDATE SET agent=excluded.agent,
 board=excluded.board, message_id=excluded.message_id, queued=excluded.queued, reason=excluded.reason,
 read_at=CASE WHEN excluded.queued OR excluded.message_id<>message_id THEN '' ELSE read_at END`,
		d.CommentID, d.RootID, d.ArtifactID, d.AgentSession, d.Agent, d.Board, d.MessageID, d.Queued, d.Reason)
	return err
}

func (s *SessionStore) ListCommentDeliveries(ctx context.Context, artifact string) ([]ArtifactCommentDelivery, error) {
	out := []ArtifactCommentDelivery{}
	err := s.reader().SelectContext(ctx, &out, `SELECT comment_id, root_id, artifact_id, agent_session, agent, board, message_id, queued, read_at, reason FROM artifact_comment_deliveries WHERE artifact_id = ? ORDER BY comment_id, agent`, artifact)
	return out, err
}

// Only comments actually returned by the authorized, redacted list were read.
// In particular, an empty no-team list proves nothing about a typed notice.
func (s *SessionStore) MarkCommentDeliveriesSeen(ctx context.Context, artifact, session string, now time.Time, commentIDs ...int64) error {
	for from := 0; from < len(commentIDs); from += commentReadChunk {
		chunk := commentIDs[from:min(from+commentReadChunk, len(commentIDs))]
		args := []any{artifact, session}
		for _, id := range chunk {
			args = append(args, id)
		}
		marks := strings.TrimSuffix(strings.Repeat("?,", len(chunk)), ",")
		predicate := `artifact_id=? AND agent_session=? AND queued=0 AND read_at='' AND agent<>'' AND comment_id IN (` + marks + `)`
		var unread bool
		if err := s.reader().GetContext(ctx, &unread, `SELECT EXISTS(SELECT 1 FROM artifact_comment_deliveries WHERE `+predicate+`)`, args...); err != nil {
			return err
		}
		if !unread {
			continue
		} // A settled or filtered GET must not acquire the WAL writer.
		args = append([]any{now.UTC().Format(ISOFormat)}, args...)
		if _, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_deliveries SET read_at=? WHERE `+predicate, args...); err != nil {
			return err
		}
	}
	return nil
}

// ReleaseReviewDelivery also releases a review's later threads: only the
// first thread's ask holds the batch, but each comment has its own receipt.
func (s *SessionStore) ReleaseReviewDelivery(ctx context.Context, commentID int64, session string, messageID int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_deliveries SET queued=0, message_id=? WHERE comment_id=? AND agent_session=? AND queued=1`, messageID, commentID, session)
	return err
}
