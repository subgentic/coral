package board

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/timefmt"
)

// Task #29712 (Hub #383929): a typed answer to a board question carries an optional submission id, one per draft in the dialog and resent on a retry. The row is written in the same transaction as the reply, so a
// lost-response retry (even after a restart or a reopen) gets the original reply back and writes nothing.

// SubmissionIDMax and submissionIDRe bound a submission id: opaque ASCII, a UUID fits.
const SubmissionIDMax = 64

var submissionIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// ValidSubmissionID reports whether id is an acceptable submission id.
func ValidSubmissionID(id string) bool { return submissionIDRe.MatchString(id) }

const (
	askSubmissionKeep      = 7 * 24 * time.Hour // rows older than this are pruned
	askSubmissionPerCaller = 500                // and a caller keeps at most this many
)

var (
	// ErrSubmissionKeyReuse: the same id by the same caller with a different answer. Never replayed.
	ErrSubmissionKeyReuse = errors.New("this submission id was already used for a different answer")
)

// ErrAskRoundStale: a typed answer named the round of the question it was written for (task #29726), and the question has been reopened since. Nothing is written. It is the check that holds when the submission row
// that would have replayed the answer is gone (the rows are kept 7 days and 500 a caller), so a stale retry cannot land in a reopened round.
var ErrAskRoundStale = errors.New("this question was reopened since the answer was written")

type askRoundKey struct{}

// WithAskRound carries the round (AskInfo.Round) the answer was written for to the write transaction. Only the answer route sets it, and only when the caller sent expected_round.
func WithAskRound(ctx context.Context, round int64) context.Context {
	return context.WithValue(ctx, askRoundKey{}, round)
}

// SubmissionReplay is returned (as the error of the post) when the submission id was already taken by this caller with this answer: nothing was written, MessageID is the original reply.
type SubmissionReplay struct{ MessageID int64 }

func (e *SubmissionReplay) Error() string { return "this answer was already received" }

// AskSubmissionRef is what the answer route hands the post: the id, the server-derived caller and the answer's text.
type AskSubmissionRef struct{ ID, Caller, Legacy, Content string }

type askSubmissionInput struct{ ID, Caller, Legacy, BodyHash string }
type askSubmissionKey struct{}

// WithAskSubmission carries the submission id of a typed answer, the server-derived caller it belongs to and the answer's text, to the write transaction. Only the answer route sets it.
func WithAskSubmission(ctx context.Context, id, caller, legacy, content string) context.Context {
	sum := sha256.Sum256([]byte(content))
	return context.WithValue(ctx, askSubmissionKey{}, askSubmissionInput{ID: id, Caller: caller, Legacy: legacy, BodyHash: hex.EncodeToString(sum[:])})
}

func (s *Store) ensureAskSubmissionsSchema(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS board_ask_submissions (project TEXT NOT NULL, ask_id INTEGER NOT NULL, submission_id TEXT NOT NULL, caller TEXT NOT NULL, body_hash TEXT NOT NULL, reply_message_id INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (project, ask_id, submission_id))`,
		`CREATE INDEX IF NOT EXISTS board_ask_submissions_caller ON board_ask_submissions(project, caller, created_at)`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

// askSubmissionCheck runs first in the typed answer's transaction: a submission already taken is replayed (same caller, same answer), or refused (another caller, or another answer).
func askSubmissionCheck(ctx context.Context, tx *sqlx.Tx, project string, ask int64) error {
	in, ok := ctx.Value(askSubmissionKey{}).(askSubmissionInput)
	if !ok {
		return nil
	}
	var row struct {
		Caller  string `db:"caller"`
		Hash    string `db:"body_hash"`
		ReplyID int64  `db:"reply_message_id"`
	}
	err := tx.GetContext(ctx, &row, `SELECT caller, body_hash, reply_message_id FROM board_ask_submissions WHERE project=? AND ask_id=? AND submission_id=?`, project, ask, in.ID)
	switch {
	case err == nil:
		// Legacy: the caller name a row written before task #29726 carries for the same person (the bare "hub_owner", before the Hub user was added to it). Only a row of exactly that name is matched, so rows written
		// since stay scoped to one Hub user, and a legacy row can be taken over by no one who was not on that owner path (one account is admitted per owner path). Such rows are gone within askSubmissionKeep.
		if row.Caller != in.Caller && (in.Legacy == "" || row.Caller != in.Legacy) {
			return ErrAskAnswered // the same 409 as any other late answer: no reply body, no id of another caller's reply
		}
		if row.Hash != in.BodyHash {
			return ErrSubmissionKeyReuse
		}
		return &SubmissionReplay{MessageID: row.ReplyID}
	case errors.Is(err, sql.ErrNoRows):
		return nil
	}
	return err
}

// askSubmissionRecord stores the submission with the reply, and prunes: old rows, and a caller's oldest beyond the cap.
func askSubmissionRecord(ctx context.Context, tx *sqlx.Tx, project string, ask, message int64) error {
	in, ok := ctx.Value(askSubmissionKey{}).(askSubmissionInput)
	if !ok {
		return nil
	}
	now := time.Now().UTC()
	if _, err := tx.ExecContext(ctx, `INSERT INTO board_ask_submissions(project, ask_id, submission_id, caller, body_hash, reply_message_id, created_at) VALUES(?,?,?,?,?,?,?)`,
		project, ask, in.ID, in.Caller, in.BodyHash, message, now.Format(timefmt.Layout)); err != nil {
		return fmt.Errorf("record submission: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM board_ask_submissions WHERE project=? AND created_at<?`, project, now.Add(-askSubmissionKeep).Format(timefmt.Layout)); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `DELETE FROM board_ask_submissions WHERE project=? AND caller=? AND rowid NOT IN (SELECT rowid FROM board_ask_submissions WHERE project=? AND caller=? ORDER BY created_at DESC, rowid DESC LIMIT `+strconv.Itoa(askSubmissionPerCaller)+`)`, project, in.Caller, project, in.Caller)
	return err
}
