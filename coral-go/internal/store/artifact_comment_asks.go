package store

import (
	"context"
	"database/sql"
	"errors"
	"github.com/subgentic/coral/internal/timefmt"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/sqlmarks"
)

// Send to agent (#6357): the owner asks one agent into one comment's thread, and the agent may reply only into a thread it was asked into.

// The limits of an ask, enforced here whatever calls it.
const (
	AskTTL = 24 * time.Hour // an ask is open this long
	// UploaderRepliesPerHour is how many replies an agent may leave on ONE file in an hour when it was never asked into the thread, because it uploaded the file (#13762, Security's cap).
	UploaderRepliesPerHour = 10
	MaxAskReplies          = 5       // replies one agent may leave in one asked thread
	MaxAskReplyBytes       = 8 << 10 // bytes in one reply
)

var (
	// ErrAskNone: the agent was never asked into this thread.
	ErrAskNone = errors.New("this agent was not asked into that thread")
	// ErrAskClosed: the ask ended (closed or expired).
	ErrAskClosed = errors.New("the ask has ended")
	// ErrAskReplyCap: the agent has left all the replies it may.
	ErrAskReplyCap = errors.New("the agent has left the most replies it may in that thread")
	// ErrUploaderHourCap: an agent that was never asked into a thread, replying on a file it uploaded (#13762), has left the most replies it may on that file in an hour.
	ErrUploaderHourCap = errors.New("the agent has left the most replies it may on that file in an hour")
	// ErrAskReplyTooBig: a reply over MaxAskReplyBytes.
	ErrAskReplyTooBig = errors.New("the reply is too long")
)

// ArtifactAsk is one agent asked into one comment's thread.
type ArtifactAsk struct {
	ID           int64   `db:"id" json:"id"`
	CommentID    int64   `db:"comment_id" json:"comment_id"`
	ArtifactID   string  `db:"artifact_id" json:"artifact_id"`
	Board        string  `db:"board" json:"board"`
	AgentSession string  `db:"agent_session" json:"agent_session"`
	AgentName    string  `db:"agent_name" json:"agent_name"`
	CreatedAt    string  `db:"created_at" json:"created_at"`
	ExpiresAt    string  `db:"expires_at" json:"expires_at"`
	ClosedAt     *string `db:"closed_at" json:"closed_at"`
	Replies      int     `db:"replies" json:"replies"`
	// SeenAt is when the agent first read the artifact's threads or replied, NudgedAt when Coral reminded it to answer in the thread (#11722).
	SeenAt   *string `db:"seen_at" json:"seen_at"`
	NudgedAt *string `db:"nudged_at" json:"nudged_at"`
	// ReadAt is when the agent first read, with coral-board read, the message that delivered this comment to it (#14130).
	ReadAt *string `db:"read_at" json:"read_at"`
	// QueuedAt is when the comment was held for this agent because it was busy (#14860); nil once delivered. QueuedMsg is the board message waiting (never sent to a browser).
	QueuedAt  *string `db:"queued_at" json:"queued_at"`
	QueuedMsg string  `db:"queued_msg" json:"-"`
	// QueuedSystem: the held message goes out as Coral's own notice (the delivery on writing a comment), not as the Operator's post (Send to agent).
	QueuedSystem int `db:"queued_system" json:"-"`
}

const artifactAskCols = "id, comment_id, artifact_id, board, agent_session, agent_name, created_at, expires_at, closed_at, replies, seen_at, nudged_at, read_at, queued_at, queued_msg, queued_system"

func (a ArtifactAsk) open(now time.Time) bool {
	if a.ClosedAt != nil {
		return false
	}
	exp, err := timefmt.ParseErr(a.ExpiresAt)
	return err == nil && now.Before(exp)
}

// Times are stored as ISOFormat, fixed width, so the SQL comparison with now (expires_at > ?) is exact.
// OpenAt is true while the ask is open at now.
func (a ArtifactAsk) OpenAt(now time.Time) bool { return a.open(now) }

// CreateArtifactAsk asks agentSession into the comment's thread, in one write: an ask still open for the same (comment, agent) is returned as it is with created false (a double click
// delivers once); one that ended or expired starts anew. The decision and the write are one transaction, so two requests at once make one ask between them.
func (s *SessionStore) CreateArtifactAsk(ctx context.Context, commentID int64, artifactID, board, agentSession, agentName string, now time.Time) (ask ArtifactAsk, created bool, err error) {
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return ArtifactAsk{}, false, err
	}
	defer tx.Rollback()
	var cur ArtifactAsk
	err = tx.GetContext(ctx, &cur, "SELECT "+artifactAskCols+" FROM artifact_comment_asks WHERE comment_id = ? AND agent_session = ?", commentID, agentSession)
	switch {
	case err == nil && cur.open(now):
		return cur, false, tx.Commit()
	case err == nil:
		_, err = tx.ExecContext(ctx, `UPDATE artifact_comment_asks SET artifact_id = ?, board = ?, agent_name = ?, created_at = ?, expires_at = ?, closed_at = NULL, replies = 0, seen_at = NULL, nudged_at = NULL, read_at = NULL, queued_at = NULL, queued_msg = '', queued_system = 0 WHERE id = ?`,
			artifactID, board, agentName, now.UTC().Format(ISOFormat), now.Add(AskTTL).UTC().Format(ISOFormat), cur.ID)
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx, `INSERT INTO artifact_comment_asks (comment_id, artifact_id, board, agent_session, agent_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			commentID, artifactID, board, agentSession, agentName, now.UTC().Format(ISOFormat), now.Add(AskTTL).UTC().Format(ISOFormat))
	}
	if err != nil {
		return ArtifactAsk{}, false, err
	}
	if err := tx.GetContext(ctx, &cur, "SELECT "+artifactAskCols+" FROM artifact_comment_asks WHERE comment_id = ? AND agent_session = ?", commentID, agentSession); err != nil {
		return ArtifactAsk{}, false, err
	}
	return cur, true, tx.Commit()
}

// GetArtifactAsk reads the ask of (comment, agent session).
func (s *SessionStore) GetArtifactAsk(ctx context.Context, commentID int64, agentSession string) (ArtifactAsk, bool, error) {
	var a ArtifactAsk
	err := s.reader().GetContext(ctx, &a, "SELECT "+artifactAskCols+" FROM artifact_comment_asks WHERE comment_id = ? AND agent_session = ?", commentID, agentSession)
	if errors.Is(err, sql.ErrNoRows) {
		return ArtifactAsk{}, false, nil
	}
	return a, err == nil, err
}

// ReserveAskReply is the one atomic check of an agent's reply into a thread (#6357): the ask must exist, be open and not expired, and be under its reply cap, and the reply under its size; the
// count is taken in the same statement that checks it, so replies arriving together cannot pass the cap between them. A nil error means one reply is counted for the agent. A reply that then
// fails to be stored is given back with ReleaseAskReply.
func (s *SessionStore) ReserveAskReply(ctx context.Context, commentID int64, agentSession string, replyBytes int, now time.Time) error {
	if replyBytes > MaxAskReplyBytes {
		return ErrAskReplyTooBig
	}
	res, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET replies = replies + 1, seen_at = COALESCE(seen_at, ?) WHERE comment_id = ? AND agent_session = ? AND closed_at IS NULL AND expires_at > ? AND replies < ?`,
		now.UTC().Format(ISOFormat), commentID, agentSession, now.UTC().Format(ISOFormat), MaxAskReplies)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 1 {
		// Answering this thread is also an observation of the delivered turn.
		_, _ = s.db.ExecContext(ctx, `UPDATE artifact_comment_deliveries SET read_at=? WHERE root_id=? AND agent_session=? AND queued=0 AND read_at='' AND agent<>''`, now.UTC().Format(ISOFormat), commentID, agentSession)
		return nil
	}
	a, found, err := s.GetArtifactAsk(ctx, commentID, agentSession)
	switch {
	case err != nil:
		return err
	case !found:
		return ErrAskNone
	case !a.open(now):
		return ErrAskClosed
	}
	return ErrAskReplyCap
}

// ResetAskReplies gives the agent a fresh reply budget in a thread (#15034): the cap is per Operator turn, so each new comment of the Operator's that reaches the agent starts its count again. Only an open ask; a
// closed or expired one stays as it is.
func (s *SessionStore) ResetAskReplies(ctx context.Context, commentID int64, agentSession string) {
	_, _ = s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET replies = 0 WHERE comment_id = ? AND agent_session = ? AND closed_at IS NULL`, commentID, agentSession)
}

// ResetThreadAskReplies gives every agent asked into the thread a fresh reply budget (task #22931): the Operator wrote in it, so each agent may answer, whether or not their comment could be delivered. Only open asks.
func (s *SessionStore) ResetThreadAskReplies(ctx context.Context, commentID int64) {
	_, _ = s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET replies = 0 WHERE comment_id = ? AND closed_at IS NULL`, commentID)
}

// ReleaseAskReply gives back a reply ReserveAskReply counted that was not stored.
func (s *SessionStore) ReleaseAskReply(ctx context.Context, commentID int64, agentSession string) {
	_, _ = s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET replies = replies - 1 WHERE comment_id = ? AND agent_session = ? AND replies > 0`, commentID, agentSession)
}

// CloseArtifactAsks ends the open asks of a comment (the comment was resolved or deleted).
func (s *SessionStore) CloseArtifactAsks(ctx context.Context, commentID int64, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET closed_at = ? WHERE comment_id = ? AND closed_at IS NULL`, now.UTC().Format(ISOFormat), commentID)
	return err
}

// CloseOpenAsksOfVersions ends the open asks of a team (board) on the comments of the given artifact versions: someone on that team answered by uploading the next version of the file, so the question
// about the older version is answered, whichever of the team's agents it was put to (#17361, walk 67). Another team's asks stay, and so does an ask whose message is still held for a busy agent (#19563): the agent has not read the comment, so the upload it made in its turn does not answer it.
func (s *SessionStore) CloseOpenAsksOfVersions(ctx context.Context, artifactIDs []string, board string, now time.Time) error {
	for _, id := range artifactIDs {
		if _, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET closed_at = ? WHERE artifact_id = ? AND board = ? AND closed_at IS NULL AND queued_at IS NULL`, now.UTC().Format(ISOFormat), id, board); err != nil {
			return err
		}
	}
	return nil
}

// DeleteAsksOfArtifact drops every ask of an artifact (the artifact was deleted).
func (s *SessionStore) DeleteAsksOfArtifact(ctx context.Context, artifactID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM artifact_comment_asks WHERE artifact_id = ?`, artifactID)
	return err
}

// CloseArtifactAsk ends one agent's ask of a comment (its message could not be delivered).
func (s *SessionStore) CloseArtifactAsk(ctx context.Context, commentID int64, agentSession string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET closed_at = ? WHERE comment_id = ? AND agent_session = ? AND closed_at IS NULL`, now.UTC().Format(ISOFormat), commentID, agentSession)
	return err
}

// DeleteArtifactAsk takes one agent's ask of a comment away altogether (#13802): a message that could not be posted leaves no row behind, so a retry is a first send and not "already sent".
func (s *SessionStore) DeleteArtifactAsk(ctx context.Context, commentID int64, agentSession string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM artifact_comment_asks WHERE comment_id = ? AND agent_session = ?`, commentID, agentSession)
	return err
}

// ListArtifactAsks are the asks of an artifact's comments, oldest first (the owner's comment list shows them).
func (s *SessionStore) ListArtifactAsks(ctx context.Context, artifactID string) ([]ArtifactAsk, error) {
	var out []ArtifactAsk
	err := s.reader().SelectContext(ctx, &out, "SELECT "+artifactAskCols+" FROM artifact_comment_asks WHERE artifact_id = ? ORDER BY id", artifactID)
	return out, err
}

// HasArtifactAsk says whether the agent session was ever asked into a thread of this artifact (open or ended): what lets an agent that did not upload it read its threads.
func (s *SessionStore) HasArtifactAsk(ctx context.Context, artifactID, agentSession string) (bool, error) {
	var n int
	err := s.reader().GetContext(ctx, &n, "SELECT COUNT(*) FROM artifact_comment_asks WHERE artifact_id = ? AND agent_session = ? LIMIT 1", artifactID, agentSession)
	return n > 0, err
}

// MarkAsksSeen records that the agent session read the threads of the artifact: the first time, on each of its open asks (#11722). The owner's thread then says "seen by <agent>".
func (s *SessionStore) MarkAsksSeen(ctx context.Context, artifactID, agentSession string, now time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET seen_at = ? WHERE artifact_id = ? AND agent_session = ? AND closed_at IS NULL AND seen_at IS NULL`, now.UTC().Format(ISOFormat), artifactID, agentSession)
	return err
}

// ReadStamp is when the agent first read the comment: the earlier of the comments-GET stamp (seen_at) and the board-read stamp (read_at), "" while neither is set (#14130).
func (a ArtifactAsk) ReadStamp() string {
	first := ""
	for _, p := range []*string{a.SeenAt, a.ReadAt} {
		if p != nil && *p != "" && (first == "" || *p < first) { // ISOFormat is fixed width: the string order is the time order
			first = *p
		}
	}
	return first
}

// LinkCommentMessage records that the board message messageID delivered the comment (the thread's root commentID) to the agent session agentSession (#14130).
func (s *SessionStore) LinkCommentMessage(ctx context.Context, board string, messageID, commentID int64, agentSession string) error {
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO artifact_comment_messages (board, message_id, comment_id, agent_session) VALUES (?, ?, ?, ?)`, board, messageID, commentID, agentSession)
	if err == nil {
		_, err = s.db.ExecContext(ctx, `UPDATE artifact_comment_deliveries SET queued=0, message_id=? WHERE root_id=? AND agent_session=? AND queued=1`, messageID, commentID, agentSession)
	}
	return err
}

// MarkCommentMessagesRead records that the agent session read the board messages messageIDs (coral-board read): for each that delivered a comment TO THAT SESSION, the thread's open ask gets its read_at, the
// first time only (#14130). A message that was for another agent stamps nothing, whoever reads it. coral-board read is the busiest call there is, so a board with no comment-message links does no write at all
// (one indexed read says so), and otherwise the ids go in one UPDATE per chunk of 500. It returns how many asks were stamped.
func (s *SessionStore) MarkCommentMessagesRead(ctx context.Context, board, agentSession string, messageIDs []int64, now time.Time) (int, error) {
	if len(messageIDs) == 0 {
		return 0, nil
	}
	var linked struct {
		Messages bool `db:"messages"`
		Receipts bool `db:"receipts"`
	}
	if err := s.reader().GetContext(ctx, &linked, `SELECT
        EXISTS(SELECT 1 FROM artifact_comment_messages WHERE board=? AND agent_session=?) AS messages,
        EXISTS(SELECT 1 FROM artifact_comment_deliveries WHERE board=? AND agent_session=? AND queued=0 AND read_at='' AND message_id>0) AS receipts`, board, agentSession, board, agentSession); err != nil {
		return 0, err
	}
	if !linked.Messages && !linked.Receipts {
		return 0, nil // nothing was ever delivered to this agent on this board: no write
	}
	stamped := 0
	stamp := now.UTC().Format(ISOFormat)
	for from := 0; from < len(messageIDs); from += commentReadChunk {
		chunk := messageIDs[from:min(from+commentReadChunk, len(messageIDs))]
		marks := sqlmarks.Marks(len(chunk))
		args := make([]any, 0, len(chunk)+5)
		args = append(args, stamp, agentSession, board, agentSession)
		for _, id := range chunk {
			args = append(args, id)
		}
		if linked.Receipts {
			if _, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_deliveries SET read_at=? WHERE read_at='' AND queued=0 AND board=? AND agent_session=? AND message_id IN (`+marks+`)`, append([]any{stamp, board, agentSession}, args[4:]...)...); err != nil {
				return stamped, err
			}
		}
		if !linked.Messages {
			continue
		}
		res, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET read_at = ? WHERE read_at IS NULL AND closed_at IS NULL AND agent_session = ?
 AND comment_id IN (SELECT comment_id FROM artifact_comment_messages WHERE board = ? AND agent_session = ? AND message_id IN (`+marks+`))`, args...)
		if err != nil {
			return stamped, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			stamped += int(n)
		}
	}
	return stamped, nil
}

// commentReadChunk is how many message ids one read stamp UPDATE takes (#14130).
const commentReadChunk = 500

// AwaitingAsks are the asks still open at now that the agent has not answered (no reply in the thread) and that Coral has not reminded it about, oldest first, at most limit (#11722). Only asks of a session that is
// live, awake and not archived: an agent that sleeps or is gone cannot be typed into, and its asks must not fill the batch and starve newer ones.
func (s *SessionStore) AwaitingAsks(ctx context.Context, now time.Time, limit int) ([]ArtifactAsk, error) {
	var out []ArtifactAsk
	err := s.reader().SelectContext(ctx, &out, "SELECT "+artifactAskCols+` FROM artifact_comment_asks WHERE closed_at IS NULL AND expires_at > ? AND replies = 0 AND nudged_at IS NULL
		AND agent_session IN (SELECT session_id FROM live_sessions WHERE COALESCE(is_archived, 0) = 0 AND COALESCE(is_sleeping, 0) = 0 AND agent_type != 'terminal') ORDER BY id LIMIT ?`, now.UTC().Format(ISOFormat), limit)
	return out, err
}

// MarkAskNudged records that Coral reminded the agent to answer in the thread, once: a second call changes nothing and says so (false).
func (s *SessionStore) MarkAskNudged(ctx context.Context, askID int64, now time.Time) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET nudged_at = ? WHERE id = ? AND nudged_at IS NULL AND replies = 0 AND closed_at IS NULL`, now.UTC().Format(ISOFormat), askID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

// ClearAskNudged takes back MarkAskNudged for a reminder that could not be typed, so the next pass tries it again (#11722).
func (s *SessionStore) ClearAskNudged(ctx context.Context, askID int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET nudged_at = NULL WHERE id = ? AND replies = 0`, askID)
	return err
}

// uploaderReplyMu makes the counting and the insert of an uploader's reply one step: the caps below hold for replies at once (the asked agent's reply counts the same way, in ReserveAskReply).
var uploaderReplyMu sync.Mutex

// CreateUploaderReply stores the reply of an agent that uploaded the file and was never asked into the thread (#13762, Security's six limits): at most MaxAskReplies replies of that agent in the thread, at most
// UploaderRepliesPerHour on the file in an hour; the first over is ErrAskReplyCap, the second ErrUploaderHourCap. It opens no ask row. The caller has checked who the agent is and that the thread is open.
func (s *SessionStore) CreateUploaderReply(ctx context.Context, c ArtifactComment, now time.Time) (ArtifactComment, error) {
	if c.ParentID == nil {
		return ArtifactComment{}, ErrBadParent
	}
	uploaderReplyMu.Lock()
	defer uploaderReplyMu.Unlock()
	// Per Operator turn (#15034): only the replies since the thread's last comment that is not an agent's count.
	var inThread int
	if err := s.db.GetContext(ctx, &inThread, `SELECT COUNT(*) FROM artifact_comments WHERE parent_id = ? AND author_kind = 'agent' AND author_subject = ? AND deleted_at IS NULL AND id > (SELECT COALESCE(MAX(id), 0) FROM artifact_comments WHERE (id = ? OR parent_id = ?) AND author_kind != 'agent' AND deleted_at IS NULL)`, *c.ParentID, c.AuthorSubject, *c.ParentID, *c.ParentID); err != nil {
		return ArtifactComment{}, err
	}
	if inThread >= MaxAskReplies {
		return ArtifactComment{}, ErrAskReplyCap
	}
	var inHour int
	since := now.Add(-time.Hour).UTC().Format(ISOFormat) // a fixed-width cutoff: the stored times are compared to the second
	if err := s.db.GetContext(ctx, &inHour, `SELECT COUNT(*) FROM artifact_comments WHERE artifact_id = ? AND author_kind = 'agent' AND author_subject = ? AND created_at >= ?`, c.ArtifactID, c.AuthorSubject, since); err != nil {
		return ArtifactComment{}, err
	}
	if inHour >= UploaderRepliesPerHour {
		return ArtifactComment{}, ErrUploaderHourCap
	}
	return s.CreateArtifactComment(ctx, c)
}

// HoldAskMessage keeps the board message of a comment for an agent that is busy (#14860): the ask row holds it until the agent is free. A second comment of the same thread is added after the first (blank line
// between), in the order they came; A closed or expired ask holds nothing (false).
func (s *SessionStore) HoldAskMessage(ctx context.Context, commentID int64, agentSession, msg string, system bool, at time.Time) (bool, error) {
	sys := 0
	if system {
		sys = 1
	}
	res, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET queued_msg = CASE WHEN queued_at IS NULL THEN ? ELSE queued_msg || char(10) || char(10) || ? END,
		queued_system = ?, queued_at = COALESCE(queued_at, ?) WHERE comment_id = ? AND agent_session = ? AND closed_at IS NULL AND expires_at > ?`,
		msg, msg, sys, at.UTC().Format(ISOFormat), commentID, agentSession, at.UTC().Format(ISOFormat))
	if err != nil {
		return false, err
	}
	k, _ := res.RowsAffected()
	return k == 1, nil
}

// HeldAsks are the asks holding a message at now, oldest hold first, whose agent is live, awake and not archived (an agent that sleeps or is gone is looked at again when it wakes). Expired and closed asks are
// not held any more (DropHeldAsks).
func (s *SessionStore) HeldAsks(ctx context.Context, limit int) ([]ArtifactAsk, error) {
	var out []ArtifactAsk
	err := s.reader().SelectContext(ctx, &out, "SELECT "+artifactAskCols+` FROM artifact_comment_asks WHERE queued_at IS NOT NULL AND closed_at IS NULL
		AND agent_session IN (SELECT session_id FROM live_sessions WHERE COALESCE(is_archived, 0) = 0 AND COALESCE(is_sleeping, 0) = 0 AND agent_type != 'terminal') ORDER BY queued_at, id LIMIT ?`, limit)
	return out, err
}

// ReleaseHeldAsks clears the hold of the given asks once their message is posted; it reports how many were released.
func (s *SessionStore) ReleaseHeldAsks(ctx context.Context, ids []int64, now time.Time) (int, error) {
	n := 0
	for _, id := range ids {
		res, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET queued_at = NULL, queued_msg = '', queued_system = 0, expires_at = ? WHERE id = ? AND queued_at IS NOT NULL`, now.Add(AskTTL).UTC().Format(ISOFormat), id)
		if err != nil {
			return n, err
		}
		k, _ := res.RowsAffected()
		n += int(k)
	}
	return n, nil
}

// ReplaceHeldBody preserves other comments appended to the same ask and the original hold deadline.
func (s *SessionStore) ReplaceHeldBody(ctx context.Context, askID int64, old, body string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE artifact_comment_asks SET queued_msg=replace(queued_msg, ?, ?) WHERE id=? AND queued_at IS NOT NULL`, old, body, askID)
	return err
}
