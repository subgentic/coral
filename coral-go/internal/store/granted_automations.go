package store

import (
	"context"
	"database/sql"
	"errors"
)

// The scheduled jobs and workflows a team's Orchestrator made itself (#27679). The route is the gate; this is the record it reads: which team made each item. An item with no row here is the Operator's.

// Kinds of a granted automation.
const (
	GrantedJob      = "job"
	GrantedWorkflow = "workflow"
)

// ErrGrantedLimit is the refusal of one more than the team's limit (the Operator's setting, automations_max).
var ErrGrantedLimit = errors.New("the team already holds as many automations made by its Orchestrator as the Operator's limit allows: delete one first")

// MarkGranted records that board's Orchestrator (madeBy is the session) made the item, only while the board holds fewer than limit (0 or less: no limit): the count and the insert are one statement, so two
// requests at once cannot both pass the limit.
func (s *ScheduleStore) MarkGranted(ctx context.Context, kind string, itemID int64, board, madeBy string, limit int) error {
	if limit <= 0 {
		limit = 1 << 30
	}
	res, err := s.db.ExecContext(ctx, `INSERT INTO granted_automations (kind, item_id, board, made_by, created_at)
		SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM granted_automations WHERE board = ?) < ?`,
		kind, itemID, board, madeBy, nowUTC(), board, limit)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrGrantedLimit
	}
	return nil
}

// GrantedBoard is the team whose Orchestrator made the item, and false when the item is not one (the Operator's, or none).
func (s *ScheduleStore) GrantedBoard(ctx context.Context, kind string, itemID int64) (string, bool, error) {
	var board string
	err := s.db.GetContext(ctx, &board, `SELECT board FROM granted_automations WHERE kind = ? AND item_id = ?`, kind, itemID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return board, err == nil, err
}

// GrantedIDs are the ids of the items of that kind the team's Orchestrator made, oldest first.
func (s *ScheduleStore) GrantedIDs(ctx context.Context, kind, board string) ([]int64, error) {
	var ids []int64
	err := s.db.SelectContext(ctx, &ids, `SELECT item_id FROM granted_automations WHERE kind = ? AND board = ? ORDER BY item_id`, kind, board)
	return ids, err
}

// ClearGranted forgets the record of an item that was deleted.
func (s *ScheduleStore) ClearGranted(ctx context.Context, kind string, itemID int64) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM granted_automations WHERE kind = ? AND item_id = ?`, kind, itemID)
	return err
}

// GrantedMadeBy maps item ids of a kind to the team that made them, for the ones that were made by an Orchestrator: the Automations list says "made by Orchestrator (team)" from it.
func (s *ScheduleStore) GrantedMadeBy(ctx context.Context, kind string) (map[int64]string, error) {
	var rows []struct {
		ID    int64  `db:"item_id"`
		Board string `db:"board"`
	}
	if err := s.db.SelectContext(ctx, &rows, `SELECT item_id, board FROM granted_automations WHERE kind = ?`, kind); err != nil {
		return nil, err
	}
	out := make(map[int64]string, len(rows))
	for _, r := range rows {
		out[r.ID] = r.Board
	}
	return out, nil
}
