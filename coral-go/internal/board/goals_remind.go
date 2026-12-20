package board

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
)

const (
	// settingGoalsRemindMin is the board_settings key for how often coral-board read
	// re-prints unchanged open goals (in minutes). Default 30; 0 = only on goal changes (#28338).
	settingGoalsRemindMin = "goals_remind_min"
	DefaultGoalsRemindMin = 30
	MaxGoalsRemindMin     = 1440
)

// GoalsRemindMin returns the board's configured open-goals reminder cadence in minutes
// (DefaultGoalsRemindMin when unset; 0 means only print when open goals change).
func (s *Store) GoalsRemindMin(ctx context.Context, project string) int {
	var raw string
	err := s.reader().GetContext(ctx, &raw, `SELECT value FROM board_settings WHERE project = ? AND key = ?`, project, settingGoalsRemindMin)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			return DefaultGoalsRemindMin
		}
		return DefaultGoalsRemindMin
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 0 || n > MaxGoalsRemindMin {
		return DefaultGoalsRemindMin
	}
	return n
}

// openGoalsDigest returns a short deterministic digest of the board's open goals
// (active and blocked — the exact set coral-board read prints), or "" when there are none.
// Unlike board_goal_meta.seq (which also increments on every task state transition for UI
// rollups), this digest changes only when an open goal is added, closed, reopened, deleted,
// or has its displayed summary fields edited (#28338).
func (s *Store) openGoalsDigest(ctx context.Context, board string) (string, error) {
	var rows []struct {
		ID        int64  `db:"id"`
		State     string `db:"state"`
		Title     string `db:"title"`
		BlockedOn string `db:"blocked_on"`
		DoneWhen  string `db:"done_when"`
	}
	if err := s.reader().SelectContext(ctx, &rows,
		`SELECT id, state, title, blocked_on, done_when FROM board_goals WHERE board_id = ? AND state IN (?, ?) ORDER BY id ASC`,
		board, GoalActive, GoalBlocked); err != nil {
		return "", err
	}
	if len(rows) == 0 {
		return "", nil
	}
	h := sha256.New()
	for _, r := range rows {
		fmt.Fprintf(h, "%d\x00%s\x00%s\x00%s\x00%s\n", r.ID, r.State, r.Title, r.BlockedOn, r.DoneWhen)
	}
	return hex.EncodeToString(h.Sum(nil))[:16], nil
}
