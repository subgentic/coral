package board

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/google/uuid"
)

// An intake is one ask posted to POST /api/intake (goal #382, task #24680): which playbook took it, the team and goal it started, and the callback_url it named (kept for the close-out, which a later
// slice sends; nothing calls it yet). The same (source, id) posted twice is one intake: the second post is answered with the first.

// Intake states: a row is "starting" from its reservation until the team and goal are recorded, then "started".
const (
	IntakeStarting = "starting"
	IntakeStarted  = "started"
)

// Intake is one row.
type Intake struct {
	ID           string `db:"id" json:"id"`
	Source       string `db:"source" json:"source"`
	ExtID        string `db:"ext_id" json:"ext_id"`
	Title        string `db:"title" json:"title"`
	Playbook     string `db:"playbook" json:"playbook"`
	PlaybookHash string `db:"playbook_hash" json:"playbook_hash"`
	BoardID      string `db:"board_id" json:"board_id"`
	GoalID       int64  `db:"goal_id" json:"goal_id"`
	CallbackURL  string `db:"callback_url" json:"callback_url"`
	State        string `db:"state" json:"state"`
	CreatedBy    string `db:"created_by" json:"created_by"`
	CreatedAt    string `db:"created_at" json:"created_at"`
	UpdatedAt    string `db:"updated_at" json:"updated_at"`
}

// ErrIntakeExists says the (source, id) was posted before; the existing row comes with it.
var ErrIntakeExists = errors.New("intake already posted")

func (s *Store) initIntakes(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS board_intakes (
			id TEXT PRIMARY KEY, source TEXT NOT NULL, ext_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', playbook TEXT NOT NULL, playbook_hash TEXT NOT NULL DEFAULT '',
			board_id TEXT NOT NULL DEFAULT '', goal_id INTEGER NOT NULL DEFAULT 0, callback_url TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'starting',
			created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		// An ask that names an id is one ask: the unique index is what makes two posts at once start one team.
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_board_intakes_ext ON board_intakes (source, ext_id) WHERE ext_id != ''`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

// ReserveIntake records an ask before its team starts. When the ask names an id that is already recorded it returns that row with ErrIntakeExists, and starts nothing.
func (s *Store) ReserveIntake(ctx context.Context, in Intake) (*Intake, error) {
	in.ID = "in-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	in.State = IntakeStarting
	now := nowUTC()
	in.CreatedAt, in.UpdatedAt = now, now
	_, err := s.db.ExecContext(ctx, `INSERT INTO board_intakes (id, source, ext_id, title, playbook, playbook_hash, callback_url, state, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.ID, in.Source, in.ExtID, in.Title, in.Playbook, in.PlaybookHash, in.CallbackURL, in.State, in.CreatedBy, now, now)
	if err != nil {
		if in.ExtID != "" && strings.Contains(err.Error(), "UNIQUE") {
			if old, gerr := s.IntakeByExt(ctx, in.Source, in.ExtID); gerr == nil && old != nil {
				return old, ErrIntakeExists
			}
		}
		return nil, err
	}
	return &in, nil
}

// IntakeByExt is the intake of this source and id, nil when none.
func (s *Store) IntakeByExt(ctx context.Context, source, extID string) (*Intake, error) {
	var in Intake
	err := s.reader().GetContext(ctx, &in, `SELECT id, source, ext_id, title, playbook, playbook_hash, board_id, goal_id, callback_url, state, created_by, created_at, updated_at FROM board_intakes WHERE source = ? AND ext_id = ?`, source, extID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &in, err
}

// GetIntake is the intake with this id, nil when none.
func (s *Store) GetIntake(ctx context.Context, id string) (*Intake, error) {
	var in Intake
	err := s.reader().GetContext(ctx, &in, `SELECT id, source, ext_id, title, playbook, playbook_hash, board_id, goal_id, callback_url, state, created_by, created_at, updated_at FROM board_intakes WHERE id = ?`, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &in, err
}

// FinishIntake records the team and goal an ask started.
func (s *Store) FinishIntake(ctx context.Context, id, boardID string, goalID int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE board_intakes SET board_id = ?, goal_id = ?, state = ?, updated_at = ? WHERE id = ?`, boardID, goalID, IntakeStarted, nowUTC(), id)
	return err
}

// DropIntake takes back a reservation whose team did not start, so the same ask can be posted again.
func (s *Store) DropIntake(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM board_intakes WHERE id = ? AND state = ?`, id, IntakeStarting)
	return err
}
