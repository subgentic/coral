package board

import (
	"context"
	"github.com/subgentic/coral/internal/timefmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/subgentic/coral/internal/clitext"
)

// The question of a "for review" artifact (#11555): the one line an agent says it needs the Operator to decide, so a review row says what is being asked. It is the UPLOAD's own: kept apart from the
// tags (a person editing a file's tags never drops it, and another agent tagging the same bytes never changes it) and set only by the session that uploaded it.

// MaxReviewQuestionRunes is the longest question kept; a longer one is cut here, on the server.
const MaxReviewQuestionRunes = 140

// CleanReviewQuestion is a question as it is stored and shown: one line (control, format, bidi and invisible characters out, whitespace folded: clitext.CleanName), cut at MaxReviewQuestionRunes.
// ok is false for one that is empty once cleaned.
func CleanReviewQuestion(s string) (q string, ok bool) {
	q = clitext.CleanName(s)
	if utf8.RuneCountInString(q) > MaxReviewQuestionRunes {
		q = strings.TrimSpace(string([]rune(q)[:MaxReviewQuestionRunes]))
	}
	return q, q != ""
}

// ArtifactQuestionRow is a stored question as the table holds it (with the asking session).
type ArtifactQuestionRow struct {
	Question string `db:"question"`
	Session  string `db:"session_id"`
	At       string `db:"asked_at"`
}

// ArtifactQuestion is the stored question of one object on a board and the session that asked it.
type ArtifactQuestion struct {
	Question string `db:"question" json:"question"`
	Session  string `db:"session_id" json:"-"`
	At       string `db:"asked_at" json:"asked_at"`
}

func (s *Store) ensureArtifactQuestionsSchema(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS artifact_questions (
		board_id   TEXT NOT NULL,
		hex        TEXT NOT NULL,
		question   TEXT NOT NULL,
		session_id TEXT NOT NULL,
		asked_at   TEXT NOT NULL,
		PRIMARY KEY (board_id, hex)
	)`)
	return err
}

// SetArtifactQuestion records question (already cleaned) for the object on the board, asked by session. A question already there from ANOTHER session is left as it is: only the agent that uploaded
// the file changes what it asks. It reports whether the stored question is this one.
func (s *Store) SetArtifactQuestion(ctx context.Context, boardID, hex, question, session string, at time.Time) (bool, error) {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO artifact_questions (board_id, hex, question, session_id, asked_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(board_id, hex) DO UPDATE SET question = excluded.question, asked_at = excluded.asked_at WHERE artifact_questions.session_id = excluded.session_id`,
		boardID, hex, question, session, at.UTC().Format(timefmt.Layout)); err != nil {
		return false, err
	}
	s.NoteArtifactsChanged(boardID)
	var got string
	if err := s.db.GetContext(ctx, &got, `SELECT question FROM artifact_questions WHERE board_id = ? AND hex = ?`, boardID, hex); err != nil {
		return false, err
	}
	return got == question, nil
}

// ArtifactQuestions maps each object of the board that has a question (its 64-hex id) to it.
func (s *Store) ArtifactQuestions(ctx context.Context, boardID string) (map[string]ArtifactQuestion, error) {
	var rows []struct {
		Hex string `db:"hex"`
		ArtifactQuestion
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT hex, question, session_id, asked_at FROM artifact_questions WHERE board_id = ?`, boardID); err != nil {
		return nil, err
	}
	out := make(map[string]ArtifactQuestion, len(rows))
	for _, r := range rows {
		out[r.Hex] = r.ArtifactQuestion
	}
	return out, nil
}

// OperatorQuestionSession is the session recorded for a question the Operator wrote (#13217): not an agent's, so a later upload of the same bytes by an agent does not change it, and the Operator's own later edit may.
const OperatorQuestionSession = "operator"

// SetArtifactQuestionByOperator records question (already cleaned) for the object on the board as the Operator's, replacing any question there, whoever asked it: the Operator sending a file for review says what they
// want decided about it (#13217). A server collaborator's question is stored under their name, "collab:<id>" (task #29459, WithStoredActor). SetArtifactQuestion is for an agent and leaves another session's question alone.
func (s *Store) SetArtifactQuestionByOperator(ctx context.Context, boardID, hex, question string, at time.Time) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO artifact_questions (board_id, hex, question, session_id, asked_at) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(board_id, hex) DO UPDATE SET question = excluded.question, session_id = excluded.session_id, asked_at = excluded.asked_at`,
		boardID, hex, question, storedActor(ctx, OperatorQuestionSession), at.UTC().Format(timefmt.Layout))
	if err == nil {
		s.NoteArtifactsChanged(boardID) // the question is on the row of the list (#13522: the kept list is built again when the revision moves)
	}
	return err
}

// A decision answers what an upload asked and clears its question (#11555); the words are kept here, apart, for the ledger that says "Approved · <question>" (#21992). Nothing else reads them: the live question stays
// the one in artifact_questions.
func (s *Store) ensureArtifactDecidedQuestionsSchema(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS artifact_decided_questions (
		board_id TEXT NOT NULL,
		hex      TEXT NOT NULL,
		question TEXT NOT NULL,
		PRIMARY KEY (board_id, hex)
	)`)
	return err
}

// ArtifactDecidedQuestions maps each object of the board whose review was decided to the question its upload asked. One read.
func (s *Store) ArtifactDecidedQuestions(ctx context.Context, boardID string) (map[string]string, error) {
	var rows []struct {
		Hex      string `db:"hex"`
		Question string `db:"question"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT hex, question FROM artifact_decided_questions WHERE board_id = ?`, boardID); err != nil {
		return nil, err
	}
	out := make(map[string]string, len(rows))
	for _, r := range rows {
		out[r.Hex] = r.Question
	}
	return out, nil
}
